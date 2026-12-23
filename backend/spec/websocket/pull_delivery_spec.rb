# frozen_string_literal: true

require "spec_helper"
require "async/promise"

# Protocol 3 connections follow scopes by cursor (doc/sync/protocol-
# redesign.md, section 2) instead of receiving broadcasts.
RSpec.describe Websocket::PullDelivery do
  let(:manager) { Websocket::ConnectionManager.instance }
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:scope) { "workspace:#{workspace[:id]}" }
  let(:socket) { flushable_socket }
  let!(:connection_id) { manager.register(socket, user[:id], nil, protocol_version: 3) }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user)
  end

  after { manager.unregister(connection_id) }

  def pull(scope, cursor: nil, verify: false, first_load: false, focus_event_id: nil, request_id: nil)
    described_class.pull(manager, connection_id, scope, cursor: cursor, verify: verify, first_load: first_load,
                                                        focus_event_id: focus_event_id, request_id: request_id
    )
  end

  def flushable_socket
    Class.new do
      attr_reader :written

      def initialize = @written = []
      def write(message) = @written << JSON.parse(message, symbolize_names: true)
      def flush = nil
      def close(*) = nil
    end.new
  end

  it "answers a pull with the scope's changes and remembers the cursor it sent" do
    pull(scope)

    message = socket.written.last
    expect(message).to include(type: "sync", scope: scope, reset: true)
    expect(manager.cursor_for(connection_id, scope)).to eq(message[:to])
  end

  describe "[SYNC-G-1009] a pull the client wants to know the answer to" do
    it "names it on the message that completes the answer" do
      pull(scope, request_id: "r-1")

      expect(socket.written.last).to include(requestId: "r-1")
    end

    it "names it only on the last part of a first load" do
      pull(scope, first_load: true, request_id: "r-1")

      first, second = socket.written.last(2)
      expect(first).not_to have_key(:requestId)
      expect(second).to include(requestId: "r-1", complete: true)
    end

    it "names nothing when the pull didn't ask" do
      pull(scope)

      expect(socket.written.last).not_to have_key(:requestId)
    end
  end

  describe "[SYNC-G-204] a first load" do
    it "sends the core of the workspace first, then the rest with the cursor" do
      list = TestFactories.task_list(workspace: workspace, user: user)

      pull(scope, first_load: true)

      first, second = socket.written.last(2)
      expect(first).to include(reset: true, complete: false, to: nil)
      expect(first[:objects].map { |o| o[:objectType] }.uniq).to contain_exactly("workspace", "member")
      expect(first[:completeTypes]).to include("workspace", "member", "event")
      expect(second).to include(reset: false, complete: true, from: nil)
      expect(second[:objects].map { |o| o[:id] }).to include(list[:id].to_s)
      expect(manager.cursor_for(connection_id, scope)).to eq(second[:to])
    end

    it "[SYNC-G-204] puts the event a deep link points at into the first part, with its children" do
      event = TestFactories.event(workspace: workspace, user: user)
      roster = TestFactories.chore_roster(event: event, user: user)
      other_event = TestFactories.event(workspace: workspace, user: user)
      TestFactories.chore_roster(event: other_event, user: user)

      pull(scope, first_load: true, focus_event_id: event[:id])

      first = socket.written.last(2).first
      rosters = first[:objects].select { |o| o[:objectType] == "choreRoster" }.map { |o| o[:id] }
      expect(rosters).to eq([roster[:id].to_s])
    end

    it "sends a reset of a scope the client already holds in one message" do
      pull(scope)

      expect(socket.written.last).to include(reset: true, complete: true)
    end
  end

  it "[SYNC-G-1101] logs each catch-up's size and time" do
    lines = []
    allow(APP_LOGGER).to receive(:info) { |&block| lines << block&.call }

    pull(scope)

    expect(lines).to include(
      match(/\[SyncMetrics\] pull scope=workspace protocol=3 trigger=client reset=true cause=none objects=\d+ deleted=0 ms=\d+/)
    )
  end

  describe "[SYNC-G-1101] the metrics line" do
    let(:lines) { [] }

    before do
      allow(APP_LOGGER).to receive(:info) { |&block| lines << block.call }
      allow(Process).to receive(:clock_gettime).and_call_original
      allow(Process).to receive(:clock_gettime).with(Process::CLOCK_MONOTONIC, :millisecond).and_return(1000, 1250)
    end

    it "says what a pull sent and how long it took" do
      TestFactories.task_list(workspace: workspace, user: user)

      pull(scope)

      objects = socket.written.last[:objects].size
      expect(lines).to eq(
        ["[SyncMetrics] pull scope=workspace protocol=3 trigger=client reset=true cause=none objects=#{objects} deleted=0 ms=250"]
      )
    end

    it "says what a poke sent, and how long its oldest change took to go out" do
      cursor = Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:to]
      manager.follow(connection_id, scope)
      manager.set_cursor(connection_id, scope, cursor)
      TestFactories.task_list(workspace: workspace, user: user)
      deleted = TestFactories.task_list(workspace: workspace, user: user)
      DB[:task_lists].where(id: deleted[:id]).delete
      DB[:sync_changes].where(scope: scope).update(changed_at: Time.now - 2)

      described_class.poke(manager, connection_id, scope, Async::Semaphore.new(1))

      expect(lines.size).to eq(1)
      line = /\A\[SyncMetrics\] pull scope=workspace protocol=3 trigger=poke reset=false objects=1 deleted=1 lag_ms=(\d+) ms=250\z/
      expect(lines.first).to match(line)
      expect(lines.first[line, 1].to_i).to be_between(2000, 10_000)
    end

    describe "the lag of a poke" do
      let(:now) { Time.at(Time.now.to_i) }

      before { allow(Time).to receive(:now).and_return(now) }

      def follow_from_head
        cursor = Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:to]
        manager.follow(connection_id, scope)
        manager.set_cursor(connection_id, scope, cursor)
        Sync::Cursor.decode(cursor).seq
      end

      def change_from(seconds_ago)
        TestFactories.task_list(workspace: workspace, user: user)
        DB[:sync_changes].where(scope: scope, seq: DB[:sync_changes].where(scope: scope).max(:seq))
                         .update(changed_at: now - seconds_ago)
      end

      def lag
        described_class.poke(manager, connection_id, scope, Async::Semaphore.new(1))
        lines.last[/lag_ms=(\d+)/, 1]&.to_i
      end

      it "is the age of the oldest change it sent, past older changes and newer ones" do
        change_from(30)
        follow_from_head
        change_from(5)
        change_from(2)

        expect(lag).to eq(5000)
      end

      it "counts only its own scope's changes in the range" do
        after = follow_from_head
        DB[:sync_changes].insert(scope: "workspace:#{SecureRandom.uuid}", seq: after + 1, object_type: "task_list",
                                 object_id: SecureRandom.uuid, op: "upsert", changed_at: now - 60
        )
        change_from(3)

        expect(lag).to eq(3000)
      end

      it "counts no change logged after the range it sent" do
        follow_from_head
        change_from(3)
        allow(Sync::ChangeLog).to receive(:catch_up).and_wrap_original do |original, **args|
          result = original.call(**args)
          DB[:sync_changes].insert(scope: scope, seq: args.fetch(:to) + 1, object_type: "task_list",
                                   object_id: SecureRandom.uuid, op: "upsert", changed_at: now - 60
          )
          result
        end

        expect(lag).to eq(3000)
      end

      it "counts a change alone in the range" do
        follow_from_head
        change_from(3)

        expect(lag).to eq(3000)
      end

      it "rounds to the nearest millisecond" do
        follow_from_head
        change_from(3.0004)
        expect(lag).to eq(3000)

        follow_from_head
        change_from(3.0006)
        expect(lag).to eq(3001)
      end

      it "is left out when compaction removed the range meanwhile" do
        after = follow_from_head
        change_from(3)
        allow(Sync::ChangeLog).to receive(:catch_up).and_wrap_original do |original, **args|
          result = original.call(**args)
          DB[:sync_changes].where(scope: scope).where { seq > after }.delete
          result
        end

        expect(lag).to be_nil
        expect(lines.last).to include("trigger=poke reset=false")
      end
    end

    it "gives no lag for a client's own pull" do
      cursor = Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:to]
      TestFactories.task_list(workspace: workspace, user: user)

      pull(scope, cursor: cursor)

      expect(lines.last).to include("trigger=client reset=false")
      expect(lines.last).not_to include("lag_ms")
    end

    it "gives no lag for a poke that reset the client" do
      manager.follow(connection_id, scope)
      manager.set_cursor(connection_id, scope, "not a cursor")
      TestFactories.task_list(workspace: workspace, user: user)

      described_class.poke(manager, connection_id, scope, Async::Semaphore.new(1))

      expect(lines.last).to include("trigger=poke reset=true")
      expect(lines.last).not_to include("lag_ms")
    end
  end

  it "answers a pull that brings nothing new" do
    pull(scope)
    cursor = socket.written.last[:to]

    expect { pull(scope, cursor: cursor) }.to change { socket.written.size }.by(1)
    expect(socket.written.last).to include(from: cursor, to: cursor, reset: false)
  end

  it "sends a first load from a cursor the server still has as one message" do
    pull(scope)
    cursor = socket.written.last[:to]
    TestFactories.task_list(workspace: workspace, user: user)

    expect { pull(scope, cursor: cursor, first_load: true) }.to change { socket.written.size }.by(1)
    expect(socket.written.last).to include(reset: false, complete: true)
  end

  it "[SYNC-G-313] sends a checksum when asked to verify, and only then" do
    pull(scope, verify: true)
    verified = socket.written.last
    pull(scope)

    expect([verified.key?(:checksum), socket.written.last.key?(:checksum)]).to eq([true, false])
  end

  it "doesn't verify a poke" do
    pull(scope, verify: true)
    TestFactories.task_list(workspace: workspace, user: user)

    Websocket::SyncPoker.deliver(scope, manager)

    expect(socket.written.last).not_to have_key(:checksum)
  end

  describe "[SYNC-G-312] the connection's pull lock" do
    let(:held) { [] }

    before do
      lock = manager.instance_variable_get(:@connections)[connection_id].pull_lock
      allow(manager).to receive(:write_to).and_wrap_original do |original, *args|
        held << lock.locked?
        original.call(*args)
      end
    end

    it "is held while a pull sends" do
      pull(scope, first_load: true)

      expect(held).to eq([true, true])
    end

    it "is held while a poke sends" do
      pull(scope)
      held.clear
      TestFactories.task_list(workspace: workspace, user: user)

      described_class.poke(manager, connection_id, scope, Async::Semaphore.new(1))

      expect(held).to eq([true])
    end
  end

  it "brings a following connection up to date when its scope changes" do
    pull(scope)
    list = TestFactories.task_list(workspace: workspace, user: user)

    Websocket::SyncPoker.deliver(scope, manager)

    expect(socket.written.last[:objects].map { |o| o[:id] }).to include(list[:id].to_s)
  end

  it "[SYNC-G-312] chains each message to the one before it" do
    pull(scope)
    TestFactories.task_list(workspace: workspace, user: user)
    Websocket::SyncPoker.deliver(scope, manager)

    first, second = socket.written.last(2)
    expect(second[:from]).to eq(first[:to])
  end

  # A change that commits while the connection's first pull is running is
  # missing from that pull's answer; its poke must still reach the
  # connection once the pull has stored its cursor.
  it "follows a scope from the moment its pull starts" do
    allow(Sync::Pull).to receive(:call).and_wrap_original do |original, **args|
      expect(manager.pullers_for(scope)).to include(connection_id)
      original.call(**args)
    end

    pull(scope)
  end

  it "stops following a scope it may not follow" do
    other = "workspace:#{TestFactories.workspace[:id]}"

    pull(other)

    expect(manager.pullers_for(other)).to be_empty
  end

  # A poke can pick the connection just before the client unfollows
  it "drops a poke for a scope the connection no longer follows" do
    pull(scope)
    manager.unfollow(connection_id, scope)

    expect { described_class.poke(manager, connection_id, scope, Async::Semaphore.new(1)) }.not_to(change { socket.written.size })
    expect(manager.pullers_for(scope)).to be_empty
  end

  it "sends a reset a poke brings in one message" do
    pull(scope)
    Sync::ForceReset.workspace(workspace[:id])

    expect { described_class.poke(manager, connection_id, scope, Async::Semaphore.new(1)) }.to change { socket.written.size }.by(1)
    expect(socket.written.last).to include(reset: true, to: be_a(String))
  end

  it "sends nothing for a poke that brings nothing new" do
    pull(scope)

    expect { Websocket::SyncPoker.deliver(scope, manager) }.not_to(change { socket.written.size })
  end

  it "only pokes connections that follow the scope" do
    other = TestFactories.workspace
    TestFactories.workspace_membership(workspace: other, user: user)
    pull("workspace:#{other[:id]}")

    expect { Websocket::SyncPoker.deliver(scope, manager) }.not_to(change { socket.written.size })
  end

  it "reports a scope the user may not follow" do
    other = TestFactories.workspace

    pull("workspace:#{other[:id]}")

    expect(socket.written.last)
      .to eq(type: "sync_error", scope: "workspace:#{other[:id]}", message: "Not allowed to sync workspace:#{other[:id]}")
  end

  it "[SYNC-G-403] tells a connection which of its client's mutations a poke includes" do
    client_id = SecureRandom.uuid
    Websocket::MessageHandler.handle(socket, connection_id, user[:id],
                                     { type: "pull", scope: scope, cursor: nil, clientId: client_id }.to_json
    )
    DB.run("SET LOCAL sync.client_id = '#{client_id}'")
    DB.run("SET LOCAL sync.mutation_id = '9'")
    TestFactories.task_list(workspace: workspace, user: user)

    Websocket::SyncPoker.deliver(scope, manager)

    expect(socket.written.last[:confirmedMutations]).to eq([9])
  end

  describe "the pull message" do
    it "[SYNC-G-204] passes a first load and its deep link on" do
      event = TestFactories.event(workspace: workspace, user: user)
      roster = TestFactories.chore_roster(event: event, user: user)

      Websocket::MessageHandler.handle(
        socket, connection_id, user[:id],
        { type: "pull", scope: scope, cursor: nil, firstLoad: true, focusEventId: event[:id] }.to_json
      )

      first = socket.written.last(2).first
      expect(first).to include(complete: false)
      expect(first[:objects].map { |o| o[:id] }).to include(roster[:id].to_s)
    end

    it "is answered through the connection" do
      Websocket::MessageHandler.handle(socket, connection_id, user[:id], { type: "pull", scope: scope, cursor: nil }.to_json)

      expect(socket.written.last).to include(type: "sync", scope: scope)
    end
  end

  describe "pulling for several connections" do
    let(:pulls) { [] }
    let(:cursor) { cursor_at(1) }
    let(:newer) { cursor_at(2) }

    before { answer_pulls }

    def cursor_at(seq)
      Sync::Cursor.encode(scope: scope, epoch: "e", seq: seq, full_due_at: Time.now)
    end

    # Stand-ins, because the fibers of an example share one database
    # connection, which can't run queries at once. The block runs during
    # each query.
    def answer_pulls
      allow(Sync::Pull).to receive(:call) do |scope:, **|
        pulls << scope
        yield if block_given?
        Dry::Monads::Success({ type: "sync", scope: scope, to: newer, reset: false, objects: [], deleted: [] })
      end
      allow(Sync::ChangeLog).to receive(:entries) do
        yield if block_given?
        instance_double(Sequel::Dataset, min: nil)
      end
    end

    def follow(count, scope)
      ids = Array.new(count) { manager.register(flushable_socket, user[:id], nil, protocol_version: 3) }
      ids.each { |id| manager.set_cursor(id, scope, cursor) }
    end

    def deliver_all(scopes)
      Sync do |task|
        scopes.map { |name| task.async { Websocket::SyncPoker.deliver(name, manager) } }.each(&:wait)
      end
    end

    # The first query waits for the gate, the others go through
    def hold_first_query(gate)
      queries = 0
      answer_pulls do
        queries += 1
        gate.wait if queries == 1
      end
    end

    after { manager.instance_variable_get(:@connections).clear }

    # As many as there are connections would use up the database pool, and
    # the tabs of one browser would update the same rows at once
    it "queries for one at a time" do
      running = 0
      most_at_once = 0
      answer_pulls do
        running += 1
        most_at_once = [most_at_once, running].max
        sleep(0.001)
        running -= 1
      end
      ids = follow(20, scope)

      Websocket::SyncPoker.deliver(scope, manager)

      expect(ids.map { |id| manager.cursor_for(id, scope) }).to all(eq(newer))
      expect(most_at_once).to eq(1)
    end

    it "still sends the answer when the lag for the log can't be read" do
      allow(Sync::ChangeLog).to receive(:entries).and_raise(Sequel::PoolTimeout, "busy")
      allow(APP_LOGGER).to receive(:error)
      id, = follow(1, scope)

      Websocket::SyncPoker.deliver(scope, manager)

      expect(manager.cursor_for(id, scope)).to eq(newer)
      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to eq("[PullDelivery] Can't read the lag of #{scope}: Sequel::PoolTimeout: busy")
      end
    end

    it "doesn't keep another scope waiting" do
      Sync do |task|
        gate = Async::Promise.new
        hold_first_query(gate)
        follow(2, scope)
        other, = follow(1, "workspace:other")
        slow = task.async { Websocket::SyncPoker.deliver(scope, manager) }

        task.with_timeout(2) { Websocket::SyncPoker.deliver("workspace:other", manager) }

        expect(manager.cursor_for(other, "workspace:other")).to eq(newer)
      ensure
        gate.resolve(true)
        slow&.wait
      end
    end

    # A forced reset pokes every scope at once
    it "queries for a few scopes at a time, however many are poked" do
      running = 0
      most_at_once = 0
      answer_pulls do
        running += 1
        most_at_once = [most_at_once, running].max
        sleep(0.001)
        running -= 1
      end
      scopes = Array.new(20) { |n| "workspace:#{n}" }
      ids = scopes.to_h { |name| [name, follow(2, name)] }

      deliver_all(scopes)

      expect(ids.flat_map { |name, followers| followers.map { |id| manager.cursor_for(id, name) } }).to all(eq(newer))
      expect(most_at_once).to eq(4)
    end

    it "lets every scope have a turn before a busy one gets its next" do
      Sync do |task|
        gate = Async::Promise.new
        answer_pulls do
          gate.wait
        end
        scopes = Array.new(8) { |n| "workspace:#{n}" }
        scopes.each { |name| follow(10, name) }
        deliveries = task.async { deliver_all(scopes) }
        # Until every scope runs a query or waits for its slot
        sleep(0.05)

        gate.resolve(true)
        deliveries.wait

        expect(pulls.first(8)).to match_array(scopes)
      end
    end

    # Those still waiting for their turn will read the later change anyway
    it "pulls again only for the connections that had their turn when it is poked again" do
      Sync do |task|
        gate = Async::Promise.new
        hold_first_query(gate)
        manager.unregister(connection_id)
        follow(3, scope)
        pokes = Array.new(3) { task.async { Websocket::SyncPoker.deliver(scope, manager) } }
        # Until every connection waits
        sleep(0.01)

        gate.resolve(true)
        pokes.each(&:wait)

        expect(pulls.size).to eq(4)
      end
    end

    it "queries for one at a time when it is poked again meanwhile" do
      running = 0
      most_at_once = 0
      answer_pulls do
        running += 1
        most_at_once = [most_at_once, running].max
        sleep(0.001)
        running -= 1
      end
      follow(3, scope)

      deliver_all([scope, scope, scope])

      expect(most_at_once).to eq(1)
    end

    # The first two are done querying and only send when the third starts
    it "queries for one at a time after earlier pokes finish sending" do
      Sync do |task|
        manager.unregister(connection_id)
        follow(1, scope)
        sends = Array.new(2) { Async::Promise.new }
        query = Async::Promise.new
        sending = sends.dup
        allow(described_class).to receive(:poke) do |_connections, _id, _scope, turns, &before_read|
          turns.acquire
          before_read.call
          if sending.any?
            turns.release
            sending.shift.wait
          else
            pulls << scope
            query.wait
            turns.release
          end
        end
        deliver = -> { task.async { Websocket::SyncPoker.deliver(scope, manager) } }

        first = deliver.call
        second = deliver.call
        sends[0].resolve(true)
        first.wait
        third = deliver.call
        sends[1].resolve(true)
        second.wait
        fourth = deliver.call
        sleep(0.01)

        expect(pulls.size).to eq(1)
      ensure
        query.resolve(true)
        [third, fourth].compact.each(&:wait)
      end
    end

    it "pulls for a connection again after its pull failed" do
      manager.unregister(connection_id)
      id, = follow(1, scope)
      allow(APP_LOGGER).to receive(:error)
      allow(manager).to receive(:try_pull_lock?).and_raise("boom")
      Websocket::SyncPoker.deliver(scope, manager)
      allow(manager).to receive(:try_pull_lock?).and_call_original

      Websocket::SyncPoker.deliver(scope, manager)

      expect(manager.cursor_for(id, scope)).to eq(newer)
    end

    it "doesn't keep a client that asks waiting for its turn" do
      Sync do |task|
        gate = Async::Promise.new
        hold_first_query(gate)
        follow(2, scope)
        # Registered last, so its turn is after those
        asking, = follow(1, scope)
        pokes = task.async { Websocket::SyncPoker.deliver(scope, manager) }

        task.with_timeout(2) do
          described_class.pull(manager, asking, scope, cursor: cursor, verify: false, first_load: false,
                                                       focus_event_id: nil, request_id: nil
          )
        end

        expect(manager.cursor_for(asking, scope)).to eq(newer)
      ensure
        gate.resolve(true)
        pokes&.wait
      end
    end

    # The pull may have read before the change it is poked for
    it "pulls again for a connection that was pulling when it was poked" do
      Sync do |task|
        gate = Async::Promise.new
        hold_first_query(gate)
        manager.unregister(connection_id)
        id, = follow(1, scope)
        asked = task.async do
          described_class.pull(manager, id, scope, cursor: cursor, verify: false, first_load: false,
                                                   focus_event_id: nil, request_id: nil
          )
        end
        poke = task.async { Websocket::SyncPoker.deliver(scope, manager) }
        expect(pulls.size).to eq(1)

        gate.resolve(true)
        [asked, poke].each(&:wait)

        expect(pulls.size).to eq(2)
      end
    end
  end
end
