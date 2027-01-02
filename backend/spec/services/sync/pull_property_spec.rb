# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Pull do
  let(:role_names) { %w[owner admin member] }
  let(:roles) { Pbt.constant_from(*role_names) }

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

  # A seeded workspace and the member whose sync is checked. Seeding is slow,
  # so make worlds before the runs, whose savepoints restore them. Runs that
  # commit each need their own.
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

  # The steps, with a first client syncing before them, and without the syncs
  # that find nothing done since the last: those clients would be the same
  def with_first_sync(steps)
    [[:client_syncs], *steps].chunk_while { |before, after| before == after && after == [:client_syncs] }.map(&:first)
  end

  def caught_up(objects, message)
    state = objects.merge(keyed(message[:objects]))
    message[:deleted].each { |deletion| state.delete([deletion[:objectType], deletion[:id]]) }
    state
  end

  # Cursors the server never issued for this scope's current epoch, or no
  # longer can serve: none, not a cursor, another scope's, ahead of the
  # counter, another epoch, an older policy digest
  def unservable_cursors(scope, viewer, other_cursor, ahead_by, now)
    state = DB[:sync_scopes].where(scope: scope).first
    due = now + 3600
    role = WorkspaceMembership.find_by_workspace_and_user(Sync::Scope.workspace_id(scope), viewer[:id])&.role
    [
      nil,
      "not a cursor",
      other_cursor,
      Sync::Cursor.encode(scope: scope, epoch: state[:epoch], seq: state[:seq] + 1 + ahead_by, full_at: now, full_due_at: due,
                          role: role
      ),
      Sync::Cursor.encode(scope: scope, epoch: SecureRandom.uuid, seq: state[:seq], full_at: now, full_due_at: due, role: role),
      Base64.urlsafe_encode64([Sync::Cursor::VERSION, scope, state[:epoch], state[:seq], 0, due.to_i, "0" * 16, role].to_json, padding: false)
    ]
  end

  # What the divergence check covers: all of a scope, but the user's own
  # scope's notifications
  def verified_checksum(scope, objects)
    if scope.start_with?("user:")
      Sync::Checksum.of(objects.reject { |object| object[:objectType] == "notification" })
    else
      Sync::Checksum.of(objects)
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
        expect(verified_checksum(scope, state.values)).to eq(message[:checksum])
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
        expect(verified_checksum(scope, state.values)).to eq(message[:checksum])
      end
    end

    world[:scopes].each_with_index do |scope, index|
      other_scope = world[:scopes][1 - index]
      unservable_cursors(scope, world[:viewer], fresh[other_scope][:cursor], ahead_by, now).each do |cursor|
        expect(pull(scope, cursor, world[:viewer], now: now)[:reset]).to be(true)
      end
    end
  end

  # The viewer's home world, and a second workspace whose members write in
  # it while the viewer joins it through an invite, leaves it and changes
  # role in it. Its history's own member steps can remove the viewer too.
  def access_world(role, member_at_start)
    world = world(role)
    other = TestFactories.workspace
    owner = TestFactories.user
    TestFactories.workspace_membership(workspace: other, user: owner, role: "owner")
    if member_at_start
      TestFactories.workspace_membership(workspace: other, user: world[:viewer], role: role)
    end
    history = SyncHistory.new(workspace: other, viewer: owner)
    history.seed
    world.merge(other: other, owner: owner, other_history: history,
                other_scope: "workspace:#{other[:id]}", user_scope: "user:#{world[:viewer][:id]}"
    )
  end

  def access_step
    Pbt.one_of(
      SyncHistory.write,
      Pbt.tuple(Pbt.constant(:client_syncs)),
      Pbt.tuple(Pbt.constant(:viewer_joins)),
      Pbt.tuple(Pbt.constant(:viewer_leaves)),
      Pbt.tuple(Pbt.constant(:viewer_role_changes), roles)
    )
  end

  def viewer_membership(world)
    WorkspaceMembership.find_by_workspace_and_user(world[:other][:id], world[:viewer][:id])
  end

  def change_access(world, step)
    action = step[0]
    membership = viewer_membership(world)
    if action == :viewer_joins && membership.nil?
      token = SecureRandom.hex(32)
      email = world[:viewer][:email].to_s
      TestFactories.workspace_invite(workspace: world[:other], invited_by: world[:owner], email: email, token: token)
      Invites::Accept.call(token_jwt: Auth::Token.encode_invite(token: token, email: email)).value!
    elsif action == :viewer_leaves && membership
      DB[:workspace_memberships].where(id: membership.id.to_s).delete
    elsif action == :viewer_role_changes && membership
      owner = WorkspaceMembership.find_by_workspace_and_user(world[:other][:id], world[:owner][:id])
      Members::UpdateRole.call(acting_membership: owner, membership_id: membership.id.to_s, new_role: step[1]).value!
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

  it "[SYNC-G-301 property] [SYNC-G-302 property] [SYNC-G-310 property] [SYNC-G-315 property] [SYNC-G-319 property] [SYNC-G-707 property] catching up from any earlier cursor reaches what a reset loads, and its checksum, without a reset" do
    worlds = role_names.to_h { |role| [role, world(role)] }
    SyncProperty.assert(Pbt.tuple(roles, SyncHistory.steps)) do |role, steps|
      world = worlds.fetch(role)
      clients = []
      with_first_sync(steps).each do |step|
        if step[0] == :client_syncs
          clients << reset_client(world)
        else
          world[:history].run(step)
        end
      end

      expect_catch_up_to_match_reset(world, clients)
    end
  end

  it "[SYNC-G-303 property] [SYNC-G-309 property] resets exactly the cursors it can't bring up to date, through compaction and epoch rotation, and never answers with an incomplete catch-up" do
    worlds = role_names.to_h { |role| [role, world(role)] }
    SyncProperty.assert(Pbt.tuple(roles, SyncHistory.steps(maintenance: true), Pbt.nat(max: 1000))) do |role, steps, ahead_by|
      world = worlds.fetch(role)
      workspace_scope = world[:scopes].first
      clock = Time.now
      clients = []
      with_first_sync(steps).each do |step|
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

  it "[SYNC-G-701 property] [SYNC-G-704 property] [SYNC-G-705 property] the user's own scope catches up to who they can see, however they gain and lose access, and only a member may sync a workspace" do
    worlds = role_names.product([true, false]).to_h { |start| [start, access_world(*start)] }
    SyncProperty.assert(Pbt.tuple(roles, Pbt.boolean, Pbt.array(access_step, max: 15))) do |role, member_at_start, steps|
      world = worlds.fetch([role, member_at_start])
      user_scope = world[:user_scope]
      clients = [{ cursor: nil, objects: {} }]
      steps.each do |step|
        action = step[0]
        if action == :client_syncs
          message = pull(user_scope, nil, world[:viewer])
          clients << { cursor: message[:to], objects: keyed(message[:objects]) }
        elsif %i[viewer_joins viewer_leaves viewer_role_changes].include?(action)
          change_access(world, step)
        else
          world[:other_history].run(step)
        end
      end

      fresh = keyed(pull(user_scope, nil, world[:viewer])[:objects])
      clients.drop(1).each do |client|
        message = pull(user_scope, client[:cursor], world[:viewer], verify: true)
        expect(message[:reset]).to be(false)
        state = caught_up(client[:objects], message)
        expect(state).to eq(fresh)
        expect(verified_checksum(user_scope, state.values)).to eq(message[:checksum])
      end

      member = !viewer_membership(world).nil?
      expect(fresh.key?(["workspace", world[:other][:id]])).to be(member)
      other_pull = described_class.call(scope: world[:other_scope], cursor: nil, user_id: world[:viewer][:id], client_id: nil, verify: false, now: Time.now)
      expect(other_pull.success?).to be(member)
    end
  end

  it "[SYNC-G-302 property] [SYNC-G-304 property] [SYNC-G-310 property] [SYNC-G-315 property] [SYNC-G-319 property] [SYNC-G-707 property] catching up reaches what a reset loads when writes commit out of order, and its checksum, without a reset", :committed do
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
