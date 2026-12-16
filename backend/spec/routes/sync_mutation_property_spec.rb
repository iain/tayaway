# frozen_string_literal: true

require "spec_helper"

# Generated histories of one client's queued commands against the real
# routes: new mutations, resends of any earlier one (also after the
# server's retention window), other users' writes in between, and servers
# that crash after doing the work, before answering. Committed, so each
# request runs in a transaction of its own, as in production, and a crash
# rolls back for real.
RSpec.describe "Sync mutation numbers over generated histories", :committed do
  def app = Rack::Lint.new(super)

  def step
    Pbt.one_of(
      Pbt.tuple(Pbt.constant(:send), command, Pbt.constant_from(:answers, :raises, :fails)),
      Pbt.tuple(Pbt.constant(:resend), Pbt.nat(max: 20)),
      Pbt.tuple(Pbt.constant(:retention_passes)),
      Pbt.tuple(Pbt.constant(:someone_else_renames), Pbt.nat(max: 20), Pbt.nat(max: 3)),
      Pbt.tuple(Pbt.constant(:client_syncs))
    )
  end

  def command
    Pbt.one_of(
      Pbt.tuple(Pbt.constant(:create_list), Pbt.nat(max: 3)),
      Pbt.tuple(Pbt.constant(:rename_list), Pbt.nat(max: 20), Pbt.nat(max: 3)),
      Pbt.tuple(Pbt.constant(:delete_list), Pbt.nat(max: 20)),
      Pbt.tuple(Pbt.constant(:add_expense), Pbt.integer(min: 1, max: 100))
    )
  end

  # A workspace with an event the client's user and one other member go to,
  # so adding an expense notifies that member
  def new_world
    workspace = TestFactories.workspace
    user = TestFactories.user
    other = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
    TestFactories.workspace_membership(workspace: workspace, user: other, role: "admin")
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.attendance(event: event, user: user)
    TestFactories.attendance(event: event, user: other)
    { workspace: workspace, event: event, user: user, other: other,
      session: TestFactories.session(user: user), client_id: SecureRandom.uuid }
  end

  def headers(world, mutation_id)
    { "HTTP_COOKIE" => "session_token=#{world[:session][:token]}", "HTTP_X_CSRF_PROTECTION" => "1",
      "CONTENT_TYPE" => "application/json",
      "HTTP_SYNC_CLIENT_ID" => world[:client_id], "HTTP_SYNC_MUTATION_ID" => mutation_id.to_s }
  end

  def list_ids(world)
    DB[:task_lists].where(workspace_id: world[:workspace][:id]).order(:id).select_map(:id)
  end

  def pick(choices, index)
    if choices.any?
      choices[index % choices.size]
    end
  end

  # The request a command makes, chosen when it is first sent: a rename or
  # delete of a list that doesn't exist yet aims at a fresh id
  def request_for(world, command)
    action = command[0]
    if action == :create_list
      [:post, "/api/task-lists",
       { id: SecureRandom.uuid, name: "List #{command[1]}", workspace_id: world[:workspace][:id] }]
    elsif action == :rename_list
      id = pick(list_ids(world), command[1]) || SecureRandom.uuid
      [:put, "/api/task-lists/#{id}", { name: "Renamed #{command[2]}" }]
    elsif action == :delete_list
      id = pick(list_ids(world), command[1]) || SecureRandom.uuid
      [:delete, "/api/task-lists/#{id}", {}]
    else
      [:post, "/api/expenses",
       { event_id: world[:event][:id], description: "Expense", amount: command[1],
         start_date: Date.today.iso8601, end_date: Date.today.iso8601 }]
    end
  end

  def deliver(world, request, mutation_id)
    method, path, body = request
    custom_request(method.to_s.upcase, path, body.to_json, headers(world, mutation_id))
    { status: last_response.status, body: last_response.body }
  end

  # Every request does its route's work, then raises or answers with a
  # server error
  def crashing(how)
    allow(Auditable).to receive(:around).and_wrap_original do |original, **args, &block|
      original.call(**args, &block)
      if how == :raises
        raise "crashed before answering"
      else
        Dry::Monads::Failure(ServiceError.new(code: :unavailable, message: "Try again soon"))
      end
    end
    yield
  ensure
    allow(Auditable).to receive(:around).and_call_original
  end

  # Everything a mutation could change, its side effects included
  def server_state(world)
    workspace_id = world[:workspace][:id]
    {
      task_lists: DB[:task_lists].where(workspace_id: workspace_id).order(:id).all,
      expenses: DB[:expenses].where(event_id: world[:event][:id]).order(:id).all,
      notifications: DB[:notifications].where(workspace_id: workspace_id).order(:id).all
    }
  end

  def workspace_scope(world)
    "workspace:#{world[:workspace][:id]}"
  end

  def pull(world, cursor)
    Sync::Pull.call(scope: workspace_scope(world), cursor: cursor, user_id: world[:user][:id],
                    client_id: world[:client_id], verify: false, now: Time.now
    ).value!
  end

  # Every pull from a cursor confirms exactly the mutations applied since
  # it, each once and in order, unless it is a reset, which the client
  # takes as confirming everything. A rejected one changed nothing, so
  # nothing confirms it: the client ends it on the rejection.
  def expect_confirmations(world, syncs, sent)
    applied = sent.select { |command| command[:answer][:status].between?(200, 299) }
    syncs.each do |sync|
      since = applied.select { |command| command[:mutation_id] > sync[:sent] }
      message = pull(world, sync[:cursor])
      if !message[:reset]
        expect(message[:confirmedMutations]).to eq(since.map { |command| command[:mutation_id] })
      end
    end
  end

  def someone_else_renames(world, index, name)
    id = pick(list_ids(world), index)
    if id
      DB[:task_lists].where(id: id).update(name: "Theirs #{name}")
    end
  end

  it "[SYNC-G-102 property] [SYNC-G-109 property] [SYNC-G-403 property] applies each mutation once and entirely, its side effects included, however often, late or after a crash it is resent, and confirms it once" do
    SyncProperty.assert(Pbt.array(step, max: 12), num_runs: 30, committed: true) do |steps|
      world = new_world
      sent = []
      syncs = [{ cursor: pull(world, nil)[:to], sent: 0 }]
      steps.each do |step|
        action = step[0]
        if action == :send
          request = request_for(world, step[1])
          mutation_id = sent.size + 1
          if step[2] != :answers
            before = server_state(world)
            crashed = crashing(step[2]) { deliver(world, request, mutation_id) }
            # A route can refuse before doing any work, and then never crashes
            if crashed[:status] != 500
              expect(crashed[:status]).to be_between(400, 499)
            end
            expect(server_state(world)).to eq(before)
          end
          sent << { request: request, mutation_id: mutation_id, answer: deliver(world, request, mutation_id) }
        elsif action == :resend
          original = pick(sent, step[1])
          if original
            before = server_state(world)
            expect(deliver(world, original[:request], original[:mutation_id])).to eq(original[:answer])
            expect(server_state(world)).to eq(before)
          end
        elsif action == :retention_passes
          Maintenance::PruneExpired.call(now: Time.now + (365 * 86_400))
          # Its session went with everything else, so the user signs in again
          world[:session] = TestFactories.session(user: world[:user])
        elsif action == :someone_else_renames
          someone_else_renames(world, step[1], step[2])
        else
          syncs << { cursor: pull(world, nil)[:to], sent: sent.size }
        end
      end

      expect_confirmations(world, syncs, sent)
    end
  end
end
