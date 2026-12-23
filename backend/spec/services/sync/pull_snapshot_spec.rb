# frozen_string_literal: true

require "spec_helper"

# A commit from another connection lands while a pull reads. Outside a
# transaction (committed: true), so the pull's own transaction sets its
# isolation and the other connection's rows are really committed.
RSpec.describe Sync::Pull, :committed do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:scope) { "workspace:#{workspace[:id]}" }

  before { TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin") }

  def pull(cursor, client_id: nil)
    described_class.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: client_id, verify: false, now: Time.now).value!
  end

  def ids(message)
    message[:objects].map { |object| object[:id] }
  end

  # Commits a list and an item in it from another connection
  def commit_elsewhere
    made = {}
    Thread.new do
      made[:list] = TestFactories.task_list(workspace: workspace, user: user)
      made[:item] = TestFactories.task_item(task_list: made[:list], user: user)
    end.join
    made
  end

  def commit_elsewhere_once(made)
    lambda do |original, *args, **kwargs|
      if made.empty?
        made.merge!(commit_elsewhere)
      end
      original.call(*args, **kwargs)
    end
  end

  it "[SYNC-G-311] [SYNC-G-307] holds a reset to one point, whatever commits while it reads" do
    made = {}
    first_read = ObjectRegistry::TYPES.find(&:workspace_audience?).model_class
    allow(first_read).to receive(:changed_since).and_wrap_original(&commit_elsewhere_once(made))

    reset = pull(nil)
    expect(ids(reset)).not_to include(made[:list][:id].to_s, made[:item][:id].to_s)

    expect(ids(pull(reset[:to]))).to include(made[:list][:id].to_s, made[:item][:id].to_s)
  end

  it "[SYNC-G-311] [SYNC-G-307] holds a catch-up to one point, whatever commits while it reads" do
    cursor = pull(nil)[:to]
    made = {}
    allow(Sync::ChangeLog).to receive(:catch_up).and_wrap_original(&commit_elsewhere_once(made))

    caught_up = pull(cursor)
    expect(ids(caught_up)).not_to include(made[:list][:id].to_s, made[:item][:id].to_s)
    expect(caught_up[:to]).to eq(cursor)

    expect(ids(pull(caught_up[:to]))).to include(made[:list][:id].to_s, made[:item][:id].to_s)
  end

  # Two tabs of one browser, whose connections can be on different workers
  it "[SYNC-G-805] answers both tabs of a client that take the same due reset at once" do
    client_id = SecureRandom.uuid
    Sync::ClientVersion.record(client_id: client_id, user_id: user[:id], protocol_version: 3)
    cursor = pull(nil)[:to]
    Sync::ForceReset.protocol(3)
    first_read = ObjectRegistry::TYPES.find(&:workspace_audience?).model_class
    allow(first_read).to receive(:changed_since).and_wrap_original do |original, *args, **kwargs|
      Thread.current[:tab]&.pause
      original.call(*args, **kwargs)
    end
    answers = {}
    tab = lambda do |name|
      lambda do |writer|
        Thread.current[:tab] = writer
        answers[name] = pull(cursor, client_id: client_id)
      end
    end
    tabs = SyncInterleaving.new(first: tab.call(:first), second: tab.call(:second))

    # Both have found the reset due before either has its answer
    tabs.advance(:first)
    tabs.advance(:second)
    tabs.finish

    expect(answers.transform_values { |answer| answer[:reset] }).to eq(first: true, second: true)
    again = answers.values.map { |answer| pull(answer[:to], client_id: client_id)[:reset] }
    expect(again).to eq([false, false])
  end

  describe "across generated histories" do
    let(:query_hook) { {} }
    let(:plan_entry) do
      Pbt.one_of(
        Pbt.tuple(Pbt.constant(:commit)),
        Pbt.tuple(Pbt.constant(:pull), Pbt.nat(max: 1), Pbt.nat(max: 3), Pbt.one_of(Pbt.nat(max: 8), Pbt.nat(max: 50)))
      )
    end

    def keyed(objects)
      objects.to_h { |object| [[object[:objectType], object[:id]], object] }
    end

    def applied(objects, message)
      if message[:reset]
        keyed(message[:objects])
      else
        state = objects.merge(keyed(message[:objects]))
        message[:deleted].each { |deletion| state.delete([deletion[:objectType], deletion[:id]]) }
        state
      end
    end

    # A seeded workspace, its member whose sync is checked, and what a reset
    # loads per scope after every commit so far. Each run makes its own.
    def generated_world(role)
      home = TestFactories.workspace
      viewer = TestFactories.user
      TestFactories.workspace_membership(workspace: home, user: viewer, role: role)
      history = SyncHistory.new(workspace: home, viewer: viewer)
      history.seed
      scopes = ["workspace:#{home[:id]}", "user:#{viewer[:id]}"]
      world = { viewer: viewer, history: history, committed: scopes.to_h { |scope| [scope, []] }, clients: scopes.to_h { |scope| [scope, []] } }
      record(world)
      world
    end

    def snapshots(world)
      world[:committed].keys.to_h { |scope| [scope, keyed(pull_as(world[:viewer], scope, nil)[:objects])] }
    end

    def record(world)
      snapshots(world).each { |scope, state| world[:committed][scope] << state }
    end

    def pull_as(viewer, scope, cursor)
      described_class.call(scope: scope, cursor: cursor, user_id: viewer[:id], client_id: nil, verify: false, now: Time.now).value!
    end

    # Commits a transaction of several writes from another connection
    def commit(history, writes)
      Thread.new do
        DB.transaction do
          writes.each { |write| history.run(write) }
        end
      end.join
    end

    def watch_queries
      main = Thread.current
      allow(DB).to receive(:execute).and_wrap_original do |original, *args, &block|
        if Thread.current == main && query_hook[:before]
          query_hook[:before].call
        end
        original.call(*args, &block)
      end
    end

    # Runs `before` just before the pull's query number `at`, so a commit
    # can land between any two of the pull's reads
    def before_query(at, before)
      count = 0
      query_hook[:before] = lambda do
        count += 1
        if count == at
          before.call
        end
      end
      yield
    ensure
      query_hook.delete(:before)
    end

    # Pulls for client number `index` of the scope, a new one past the last,
    # with the next transaction committing before the pull's query number
    # `at`, or after the pull if it makes fewer
    def pull_while_committing(world, scope, index, at, writes)
      clients = world[:clients][scope]
      client = clients[index]
      if client.nil?
        client = { cursor: nil, objects: {} }
        clients << client
      end
      commit_writes = lambda do
        if writes
          commit(world[:history], writes)
          writes = nil
        end
      end
      message = before_query(at, commit_writes) { pull_as(world[:viewer], scope, client[:cursor]) }
      commit_writes.call
      record(world)
      client[:cursor] = message[:to]
      client[:objects] = applied(client[:objects], message)
      client[:objects]
    end

    # A client's state after any pull, reset or catch-up, must be one of the
    # states after a commit, so it holds no part of a transaction without
    # the rest and no commit without those before it; and catching up from
    # its cursor must still bring it to the final state, so the cursor is
    # not past it.
    it "[SYNC-G-307 property] [SYNC-G-311 property] a pull holds the scope as it was at one commit, whatever commits between its reads" do
      watch_queries
      transactions = Pbt.array(Pbt.array(SyncHistory.write, min: 2, max: 4), max: 5)
      roles = Pbt.constant_from("owner", "admin", "member")
      SyncProperty.assert(Pbt.tuple(roles, transactions, Pbt.array(plan_entry, max: 10)), num_runs: 50, committed: true) do |role, pending, plan|
        world = generated_world(role)
        pending = pending.dup
        plan.each do |entry|
          if entry[0] == :commit && pending.any?
            commit(world[:history], pending.shift)
            record(world)
          elsif entry[0] == :pull
            scope = world[:committed].keys[entry[1]]
            state = pull_while_committing(world, scope, entry[2], entry[3], pending.shift)
            expect(world[:committed][scope].include?(state)).to be(true), "#{scope} after a pull matches no committed state"
          end
        end

        final = snapshots(world)
        world[:clients].each do |scope, clients|
          clients.each do |client|
            expect(applied(client[:objects], pull_as(world[:viewer], scope, client[:cursor]))).to eq(final[scope])
          end
        end
      end
    end
  end
end
