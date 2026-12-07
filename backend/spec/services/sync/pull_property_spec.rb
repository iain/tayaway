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

  def pull(scope, cursor, viewer, verify: false)
    described_class.call(scope: scope, cursor: cursor, user_id: viewer[:id], client_id: nil, verify: verify).value!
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
  def reset_client(world)
    world[:scopes].to_h do |scope|
      message = pull(scope, nil, world[:viewer])
      [scope, { cursor: message[:to], objects: keyed(message[:objects]) }]
    end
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
