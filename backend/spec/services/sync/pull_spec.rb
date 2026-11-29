# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Pull do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:scope) { "workspace:#{workspace[:id]}" }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
  end

  def pull(cursor, scope_name = scope, now: Time.now)
    described_class.call(scope: scope_name, cursor: cursor, user_id: user[:id], now: now).value!
  end

  def object_ids(message, type)
    message[:objects].select { |o| o[:objectType] == type }.map { |o| o[:id] }
  end

  it "sends everything, with a cursor, to a client without one" do
    list = TestFactories.task_list(workspace: workspace, user: user)

    message = pull(nil)

    expect(message).to include(type: "sync", scope: scope, from: nil, reset: true)
    expect(object_ids(message, "taskList")).to eq([list[:id].to_s])
    expect(message[:to]).to be_a(String)
  end

  it "sends only what changed since the client's cursor" do
    TestFactories.task_list(workspace: workspace, user: user)
    cursor = pull(nil)[:to]
    added = TestFactories.task_list(workspace: workspace, user: user)

    message = pull(cursor)

    expect(message).to include(from: cursor, reset: false)
    expect(object_ids(message, "taskList")).to eq([added[:id].to_s])
  end

  # Bug #9: the timestamp path misses a row stamped before the cursor but
  # committed after it (a long transaction). The log numbers at commit.
  it "[SYNC-G-302] returns a change committed after the cursor, however old its timestamps" do
    cursor = pull(nil)[:to]
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB.run("ALTER TABLE task_lists DISABLE TRIGGER update_task_lists_updated_at")
    DB[:task_lists].where(id: list[:id]).update(created_at: Time.now - 3600, updated_at: Time.now - 3600)
    DB.run("ALTER TABLE task_lists ENABLE TRIGGER update_task_lists_updated_at")

    expect(object_ids(pull(cursor), "taskList")).to eq([list[:id].to_s])
  end

  it "[SYNC-G-403] lists the requesting client's mutations the message includes" do
    cursor = pull(nil)[:to]
    client_id = SecureRandom.uuid
    DB.run("SET LOCAL sync.client_id = '#{client_id}'")
    DB.run("SET LOCAL sync.mutation_id = '5'")
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB.run("SET LOCAL sync.mutation_id = '6'")
    DB[:task_lists].where(id: list[:id]).update(name: "Renamed by a later mutation")

    message = described_class.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: client_id).value!

    expect(message[:confirmedMutations]).to eq([5, 6])
  end

  it "[SYNC-G-313] adds a checksum of the scope's state when asked" do
    TestFactories.task_list(workspace: workspace, user: user)
    cursor = pull(nil)[:to]

    message = described_class.call(scope: scope, cursor: cursor, user_id: user[:id], verify: true).value!

    full = pull(nil)
    expect(message[:checksum]).to eq(Sync::Checksum.of(full[:objects]))
  end

  it "leaves the checksum out unless asked" do
    expect(pull(nil)).not_to have_key(:checksum)
  end

  it "[SYNC-G-1004] says who made each change" do
    cursor = pull(nil)[:to]
    other = TestFactories.user
    client_id = SecureRandom.uuid
    DB[:sync_clients].insert(client_id: client_id, user_id: other[:id])
    DB.run("SET LOCAL sync.client_id = '#{client_id}'")
    DB.run("SET LOCAL sync.mutation_id = '1'")
    list = TestFactories.task_list(workspace: workspace, user: other)

    message = pull(cursor)

    expect(message[:changedBy]).to eq(list[:id].to_s => other[:id].to_s)
  end

  # A client that catches up from its cursor ends up where a client that
  # resets does (SYNC-G-315, and with it SYNC-G-301 for these changes)
  it "[SYNC-G-315] reaches the same state by catching up as by resetting" do
    kept = TestFactories.task_list(workspace: workspace, user: user)
    doomed = TestFactories.task_list(workspace: workspace, user: user)
    event = TestFactories.event(workspace: workspace, user: user)
    first = pull(nil)
    state = first[:objects].to_h { |o| [[o[:objectType], o[:id]], o] }

    DB[:task_lists].where(id: kept[:id]).update(name: "Renamed")
    DB[:task_lists].where(id: doomed[:id]).delete
    TestFactories.task_item(task_list: kept, user: user)
    DB[:events].where(id: event[:id]).update(name: "Moved")
    caught_up = pull(first[:to])
    caught_up[:objects].each { |o| state[[o[:objectType], o[:id]]] = o }
    caught_up[:deleted].each { |d| state.delete([d[:objectType], d[:id]]) }

    expect(Sync::Checksum.of(state.values)).to eq(Sync::Checksum.of(pull(nil)[:objects]))
  end

  it "[SYNC-G-308] answers a client at the head with nothing new and the same cursor" do
    cursor = pull(nil)[:to]

    message = pull(cursor)

    expect(message).to include(from: cursor, to: cursor, objects: [], deleted: [])
  end

  it "[SYNC-G-313] decides the periodic full sync from the server's clock alone" do
    cursor = pull(nil)[:to]

    expect(pull(cursor, now: Time.now + (21 * 3600))[:reset]).to be(false)
    expect(pull(cursor, now: Time.now + (25 * 3600))[:reset]).to be(true)
  end

  describe "[SYNC-G-309] resets a cursor it can't bring up to date" do
    it "from another epoch, as after restoring a backup" do
      cursor = pull(nil)[:to]
      DB[:sync_scopes].where(scope: scope).update(epoch: Sequel.function(:gen_random_uuid))

      expect(pull(cursor)[:reset]).to be(true)
    end

    it "from behind the compaction horizon" do
      TestFactories.task_list(workspace: workspace, user: user)
      cursor = pull(nil)[:to]
      TestFactories.task_list(workspace: workspace, user: user)
      DB[:sync_scopes].where(scope: scope).update(horizon: Sequel[:seq])

      expect(pull(cursor)[:reset]).to be(true)
    end

    it "ahead of the scope's counter" do
      fields = Sync::Cursor.decode(pull(nil)[:to])
      ahead = Sync::Cursor.encode(scope: scope, epoch: fields.epoch, seq: fields.seq + 5,
                                  full_due_at: fields.full_due_at
      )

      expect(pull(ahead)[:reset]).to be(true)
    end

    it "[SYNC-G-702] from before a change to the permission policies" do
      cursor = pull(nil)[:to]
      allow(Sync::Cursor).to receive(:policy_digest).and_return("policies-after-a-deploy")

      expect(pull(cursor)[:reset]).to be(true)
    end

    it "for another scope" do
      other = TestFactories.workspace
      TestFactories.workspace_membership(workspace: other, user: user)
      cursor = pull(nil, "workspace:#{other[:id]}")[:to]

      expect(pull(cursor)[:reset]).to be(true)
    end
  end

  it "keeps the full-sync due time across partial pulls" do
    cursor = pull(nil)[:to]
    TestFactories.task_list(workspace: workspace, user: user)

    expect(Sync::Cursor.decode(pull(cursor)[:to]).full_due_at).to eq(Sync::Cursor.decode(cursor).full_due_at)
  end

  it "sends the user's own scope: workspaces, memberships and notifications" do
    TestFactories.notification(user: user, workspace: workspace)

    message = pull(nil, "user:#{user[:id]}")

    expect(message[:objects].map { |o| o[:objectType] }.uniq).to contain_exactly("workspace", "member", "notification")
  end

  it "[SYNC-G-701] refuses a workspace the user isn't a member of" do
    other = TestFactories.workspace

    result = described_class.call(scope: "workspace:#{other[:id]}", cursor: nil, user_id: user[:id])

    expect(result.failure.code).to eq(:forbidden)
  end

  it "refuses another user's scope" do
    result = described_class.call(scope: "user:#{SecureRandom.uuid}", cursor: nil, user_id: user[:id])

    expect(result.failure.code).to eq(:forbidden)
  end
end
