# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Pull do
  let(:roles) { Pbt.constant_from("owner", "admin", "member") }

  # Outside a transaction (committed: true) there is nothing to set
  before do |example|
    if !example.metadata[:committed]
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    end
  end

  def pull(scope, cursor, viewer, verify: false, now: Time.now)
    described_class.call(scope: scope, cursor: cursor, user_id: viewer[:id], client_id: nil, verify: verify, now: now).value!
  end

  def keyed(objects)
    objects.to_h { |object| [[object[:objectType], object[:id]], object] }
  end

  # A seeded workspace and the member whose sync is checked. Each run makes
  # its own: the savepoint rolls back a memoised one.
  def world(role)
    workspace = TestFactories.workspace
    viewer = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: viewer, role: role)
    history = SyncHistory.new(workspace: workspace, viewer: viewer)
    history.seed
    { viewer: viewer, history: history, scopes: ["workspace:#{workspace[:id]}", "user:#{viewer[:id]}"] }
  end

  # What a client holds per scope after a reset: its cursor and its objects
  def reset_client(world, now: Time.now)
    world[:scopes].to_h do |scope|
      message = pull(scope, nil, world[:viewer], now: now)
      [scope, { cursor: message[:to], objects: keyed(message[:objects]) }]
    end
  end

  def caught_up(objects, message)
    state = objects.merge(keyed(message[:objects]))
    message[:deleted].each { |deletion| state.delete([deletion[:objectType], deletion[:id]]) }
    state
  end

  # Cursors the server never issued for this scope's current epoch, or no
  # longer can serve: none, not a cursor, another scope's, ahead of the
  # counter, another epoch, an older policy digest
  def unservable_cursors(scope, other_cursor, ahead_by, now)
    state = DB[:sync_scopes].where(scope: scope).first
    due = now + 3600
    [
      nil,
      "not a cursor",
      other_cursor,
      Sync::Cursor.encode(scope: scope, epoch: state[:epoch], seq: state[:seq] + 1 + ahead_by, full_due_at: due),
      Sync::Cursor.encode(scope: scope, epoch: SecureRandom.uuid, seq: state[:seq], full_due_at: due),
      Base64.urlsafe_encode64([Sync::Cursor::VERSION, scope, state[:epoch], state[:seq], due.to_i, "0" * 16].to_json, padding: false)
    ]
  end

  def expect_catch_up_to_match_reset(world, clients)
    fresh = reset_client(world)
    clients.each do |client|
      world[:scopes].each do |scope|
        message = pull(scope, client[scope][:cursor], world[:viewer], verify: true)
        expect(message[:reset]).to be(false)
        state = client[scope][:objects].merge(keyed(message[:objects]))
        message[:deleted].each { |deletion| state.delete([deletion[:objectType], deletion[:id]]) }
        expect(state).to eq(fresh[scope][:objects])
        expect(Sync::Checksum.of(state.values)).to eq(message[:checksum])
      end
    end
  end

  # A client's cursor must reset once its scope's epoch rotated or its full
  # sync fell due, and must not while nothing happened that could stop the
  # server serving it. Compaction may go either way. Whichever it is, the
  # client ends up with what a reset loads.
  def expect_resets_as_modelled(world, clients, now, ahead_by)
    fresh = reset_client(world, now: now)
    clients.each do |client|
      world[:scopes].each do |scope|
        held = client[:held][scope]
        message = pull(scope, held[:cursor], world[:viewer], verify: true, now: now)
        if client[:must_reset].include?(scope)
          expect(message[:reset]).to be(true)
        elsif !client[:may_reset].include?(scope)
          expect(message[:reset]).to be(false)
        end
        state = if message[:reset]
                  keyed(message[:objects])
                else
                  caught_up(held[:objects], message)
                end
        expect(state).to eq(fresh[scope][:objects])
        expect(Sync::Checksum.of(state.values)).to eq(message[:checksum])
      end
    end

    world[:scopes].each_with_index do |scope, index|
      other_scope = world[:scopes][1 - index]
      unservable_cursors(scope, fresh[other_scope][:cursor], ahead_by, now).each do |cursor|
        expect(pull(scope, cursor, world[:viewer], now: now)[:reset]).to be(true)
      end
    end
  end

  def new_client(world, now)
    { held: reset_client(world, now: now), must_reset: [], may_reset: [] }
  end

  # Runs the writes in one transaction, pausing after each; a transaction
  # Postgres aborts for a deadlock wrote nothing, which is a fine outcome
  def writer(history, writes)
    lambda do |interleaving|
      DB.transaction do
        writes.each do |write|
          history.run(write)
          interleaving.pause
        end
      end
    rescue Sequel::DatabaseError => e
      raise unless e.cause.is_a?(PG::TRDeadlockDetected)
    end
  end

  it "[SYNC-G-315 property] [SYNC-G-319 property] [SYNC-G-707 property] catching up from any earlier cursor reaches what a reset loads, and its checksum, without a reset" do
    SyncProperty.assert(Pbt.tuple(roles, SyncHistory.steps)) do |role, steps|
      world = world(role)
      clients = [reset_client(world)]
      steps.each do |step|
        if step[0] == :client_syncs
          clients << reset_client(world)
        else
          world[:history].run(step)
        end
      end

      expect_catch_up_to_match_reset(world, clients)
    end
  end

  it "[SYNC-G-309 property] resets exactly the cursors it can't bring up to date, through compaction and epoch rotation, and never answers with an incomplete catch-up" do
    SyncProperty.assert(Pbt.tuple(roles, SyncHistory.steps(maintenance: true), Pbt.nat(max: 1000))) do |role, steps, ahead_by|
      world = world(role)
      workspace_scope = world[:scopes].first
      clock = Time.now
      clients = [new_client(world, clock)]
      steps.each do |step|
        action = step[0]
        if action == :client_syncs
          clients << new_client(world, clock)
        elsif action == :full_sync_due
          clock += Sync::Pull::FULL_SYNC_INTERVAL
          clients.each { |client| client[:must_reset].concat(world[:scopes]) }
        else
          world[:history].run(step)
          if action == :rotate_epoch && step[1] == :workspace
            clients.each { |client| client[:must_reset] << workspace_scope }
          elsif action == :rotate_epoch
            clients.each { |client| client[:must_reset].concat(world[:scopes]) }
          elsif action == :compact
            clients.each { |client| client[:may_reset].concat(world[:scopes]) }
          end
        end
      end

      expect_resets_as_modelled(world, clients, clock, ahead_by)
    end
  end

  it "[SYNC-G-315 property] [SYNC-G-319 property] [SYNC-G-707 property] catching up reaches what a reset loads when writes commit out of order, and its checksum, without a reset", :committed do
    writes = Pbt.array(SyncHistory.write, max: 4)
    order = Pbt.array(Pbt.constant_from(:first, :second, :client_syncs), max: 12)
    SyncProperty.assert(Pbt.tuple(roles, writes, writes, order), num_runs: 50, committed: true) do |role, first, second, order|
      world = world(role)
      interleaving = SyncInterleaving.new(first: writer(world[:history], first), second: writer(world[:history], second))
      clients = [reset_client(world)]
      order.each do |entry|
        if entry == :client_syncs
          clients << reset_client(world)
        else
          interleaving.advance(entry)
        end
      end
      interleaving.finish

      expect_catch_up_to_match_reset(world, clients)
    end
  end
end
