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

  def call(scope: self.scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false, now: Time.now)
    described_class.call(scope: scope, cursor: cursor, user_id: user_id, client_id: client_id, verify: verify, now: now)
  end

  def pull(cursor, scope_name = scope, now: Time.now)
    call(scope: scope_name, cursor: cursor, now: now).value!
  end

  def object_ids(message, type)
    message[:objects].select { |o| o[:objectType] == type }.map { |o| o[:id] }
  end

  it "sends everything, with a cursor, to a client without one" do
    list = TestFactories.task_list(workspace: workspace, user: user)

    message = pull(nil)

    expect(message).to include(type: "sync", scope: scope, from: nil, reset: true, resetCause: "none")
    expect(object_ids(message, "taskList")).to eq([list[:id].to_s])
    expect(message[:to]).to be_a(String)
  end

  it "sends only what changed since the client's cursor" do
    TestFactories.task_list(workspace: workspace, user: user)
    cursor = pull(nil)[:to]
    added = TestFactories.task_list(workspace: workspace, user: user)

    message = pull(cursor)

    expect(message).to include(type: "sync", scope: scope, from: cursor, reset: false)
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

  it "[SYNC-G-403] [SYNC-G-1104] lists the requesting client's mutations the message includes" do
    cursor = pull(nil)[:to]
    client_id = SecureRandom.uuid
    DB.run("SET LOCAL sync.client_id = '#{client_id}'")
    DB.run("SET LOCAL sync.mutation_id = '5'")
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB.run("SET LOCAL sync.mutation_id = '6'")
    DB[:task_lists].where(id: list[:id]).update(name: "Renamed by a later mutation")

    message = call(cursor: cursor, client_id: client_id).value!

    expect(message[:confirmedMutations]).to eq([5, 6])
  end

  it "[SYNC-G-313] adds a checksum of the scope's state when asked" do
    TestFactories.task_list(workspace: workspace, user: user)
    cursor = pull(nil)[:to]

    message = call(cursor: cursor, verify: true).value!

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

  it "[SYNC-G-902] sends a change from the user's other device as one from anyone: the object, who made it, and no confirmation" do
    cursor = pull(nil)[:to]
    this_device = SecureRandom.uuid
    other_device = SecureRandom.uuid
    DB[:sync_clients].insert(client_id: this_device, user_id: user[:id], last_mutation_id: 4)
    DB[:sync_clients].insert(client_id: other_device, user_id: user[:id], last_mutation_id: 9)
    DB.run("SET LOCAL sync.client_id = '#{other_device}'")
    DB.run("SET LOCAL sync.mutation_id = '9'")
    list = TestFactories.task_list(workspace: workspace, user: user)

    message = call(cursor: cursor, client_id: this_device).value!

    expect(object_ids(message, "taskList")).to eq([list[:id].to_s])
    expect(message[:changedBy]).to eq(list[:id].to_s => user[:id].to_s)
    expect(message[:confirmedMutations]).to eq([])
    expect(call(client_id: this_device).value![:confirmedUpTo]).to eq(4)
  end

  # A client that catches up from its cursor ends up where a client that
  # resets does, holding what the server holds
  it "[SYNC-G-301] [SYNC-G-315] reaches the same state by catching up as by resetting" do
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
    expect(pull(cursor, now: Time.now + (25 * 3600))).to include(reset: true, resetCause: "due")
  end

  describe "[SYNC-G-309] [SYNC-G-1101] resets a cursor it can't bring up to date, saying why" do
    it "from another epoch, as after restoring a backup" do
      cursor = pull(nil)[:to]
      DB[:sync_scopes].where(scope: scope).update(epoch: Sequel.function(:gen_random_uuid))

      expect(pull(cursor)).to include(reset: true, resetCause: "epoch")
    end

    it "that is unreadable, as from an earlier release" do
      expect(pull("not a cursor")).to include(reset: true, resetCause: "unreadable")
    end

    it "from behind the compaction horizon" do
      TestFactories.task_list(workspace: workspace, user: user)
      cursor = pull(nil)[:to]
      TestFactories.task_list(workspace: workspace, user: user)
      DB[:sync_scopes].where(scope: scope).update(horizon: Sequel[:seq])

      expect(pull(cursor)).to include(reset: true, resetCause: "horizon")
    end

    it "but not from right at the horizon, which has seen everything compaction removed" do
      TestFactories.task_list(workspace: workspace, user: user)
      cursor = pull(nil)[:to]
      DB[:sync_scopes].where(scope: scope).update(horizon: Sequel[:seq])
      TestFactories.task_list(workspace: workspace, user: user)

      expect(pull(cursor)).to include(reset: false)
    end

    it "ahead of the scope's counter" do
      fields = Sync::Cursor.decode(pull(nil)[:to])
      ahead = Sync::Cursor.encode(scope: scope, epoch: fields.epoch, seq: fields.seq + 5,
                                  full_at: fields.full_at, full_due_at: fields.full_due_at, role: "admin"
      )

      expect(pull(ahead)).to include(reset: true, resetCause: "ahead")
    end

    it "[SYNC-G-702] from before a change to the permission policies" do
      cursor = pull(nil)[:to]
      stub_const("Sync::Cursor::POLICY_DIGEST", "policies-after-a-deploy")

      expect(pull(cursor)).to include(reset: true, resetCause: "policies")
    end

    it "[SYNC-G-702] from before a change to the user's role in the workspace" do
      cursor = pull(nil)[:to]
      event = TestFactories.event(workspace: workspace, user: TestFactories.user)
      DB[:workspace_memberships].where(user_id: user[:id]).update(role: "member")

      message = pull(cursor)

      expect(message).to include(reset: true, resetCause: "role")
      expect(object_ids(message, "event")).to eq([event[:id].to_s])
      expect(pull(message[:to])[:reset]).to be(false)
    end

    it "for another scope" do
      other = TestFactories.workspace
      TestFactories.workspace_membership(workspace: other, user: user)
      cursor = pull(nil, "workspace:#{other[:id]}")[:to]

      expect(pull(cursor)).to include(reset: true, resetCause: "scope")
    end

    it "naming another scope, even with this scope's epoch and number" do
      fields = Sync::Cursor.decode(pull(nil)[:to])
      elsewhere = Sync::Cursor.encode(scope: "workspace:#{SecureRandom.uuid}", epoch: fields.epoch, seq: fields.seq,
                                      full_at: fields.full_at, full_due_at: fields.full_due_at, role: "admin"
      )

      expect(pull(elsewhere)).to include(reset: true, resetCause: "scope")
    end
  end

  it "keeps the times of the last and next full sync across partial pulls" do
    now = Time.at(1_800_000_000, 123_456)
    cursor = pull(nil, now: now)[:to]
    TestFactories.task_list(workspace: workspace, user: user)

    before = Sync::Cursor.decode(cursor)
    after = Sync::Cursor.decode(pull(cursor, now: now + 60)[:to])

    expect(after.seq).to be > before.seq
    expect(after).to have_attributes(full_at: now, full_due_at: before.full_due_at)
  end

  # Protocol 3: the membership reaches the user's own scope, and the client
  # then follows the workspace's scope with no cursor
  it "[SYNC-G-704] brings a new member the workspace and every object in it, however old" do
    old_list = TestFactories.task_list(workspace: workspace, user: user)
    newcomer = TestFactories.user
    own_scope = "user:#{newcomer[:id]}"
    before_joining = call(scope: own_scope, user_id: newcomer[:id]).value![:to]

    TestFactories.workspace_membership(workspace: workspace, user: newcomer)
    joined = call(scope: own_scope, cursor: before_joining, user_id: newcomer[:id]).value!
    first_pull = call(user_id: newcomer[:id]).value!

    expect(object_ids(joined, "workspace")).to eq([workspace[:id].to_s])
    expect(object_ids(first_pull, "taskList")).to eq([old_list[:id].to_s])
  end

  it "sends the user's own scope: workspaces, memberships and notifications" do
    TestFactories.notification(user: user, workspace: workspace)

    message = pull(nil, "user:#{user[:id]}")

    expect(message[:objects].map { |o| o[:objectType] }.uniq).to contain_exactly("workspace", "member", "notification")
  end

  it "[SYNC-G-701] refuses a workspace the user isn't a member of" do
    other = TestFactories.workspace

    result = call(scope: "workspace:#{other[:id]}")

    expect(result.failure.code).to eq(:forbidden)
  end

  it "refuses another user's scope" do
    result = call(scope: "user:#{SecureRandom.uuid}")

    expect(result.failure.code).to eq(:forbidden)
  end

  describe "scope names" do
    it "refuses a user scope with anything after the user's id" do
      expect(call(scope: "user:#{user[:id]}:extra").failure.code).to eq(:forbidden)
    end

    it "refuses a workspace scope named after the user" do
      expect(call(scope: "workspace:#{user[:id]}").failure.code).to eq(:forbidden)
    end

    it "says which scope it refused" do
      expect(call(scope: "workspace:nope").failure.message).to eq("Not allowed to sync workspace:nope")
    end

    it "refuses a workspace id that isn't one" do
      expect(call(scope: "workspace:not-a-uuid").failure.code).to eq(:forbidden)
    end

    it "refuses a member's workspace scope not written as the log names it, so no empty alias scope is made" do
      expect(call(scope: "workspace:#{workspace[:id].to_s.upcase}").failure.code).to eq(:forbidden)
    end

    it "refuses a user scope named after a workspace the user is in" do
      expect(call(scope: "user:#{workspace[:id]}").failure.code).to eq(:forbidden)
    end
  end

  it "sends a scope nothing was ever logged in" do
    fresh = TestFactories.user
    own = "user:#{fresh[:id]}"

    message = call(scope: own, user_id: fresh[:id]).value!

    expect(message).to include(reset: true, objects: [])
    expect(Sync::Cursor.decode(message[:to]).seq).to eq(0)
  end

  it "sends a reset with the client's cursor as `from`, confirming nothing by name and naming nobody" do
    stale = Sync::Cursor.encode(scope: "workspace:#{SecureRandom.uuid}", epoch: SecureRandom.uuid, seq: 1,
                                full_at: Time.now, full_due_at: Time.now + 3600, role: "admin"
    )
    now = Time.at(1_800_000_000.123456r).utc

    message = call(cursor: stale, client_id: SecureRandom.uuid, now: now).value!

    expect(message).to include(from: stale, reset: true, deleted: [], confirmedMutations: [], changedBy: {},
                               syncedAt: "2027-01-15T08:00:00.123Z"
    )
  end

  describe "[SYNC-G-304] how far a reset includes the requesting client's mutations" do
    it "is every mutation up to the last the server processed from it" do
      client_id = SecureRandom.uuid
      DB[:sync_clients].insert(client_id: SecureRandom.uuid, user_id: user[:id], last_mutation_id: 9)
      DB[:sync_clients].insert(client_id: client_id, user_id: user[:id], last_mutation_id: 7)

      expect(call(client_id: client_id).value![:confirmedUpTo]).to eq(7)
    end

    it "is none for a client the server never heard from, another user's, or an id that isn't one" do
      theirs = SecureRandom.uuid
      DB[:sync_clients].insert(client_id: theirs, user_id: TestFactories.user[:id], last_mutation_id: 7)

      expect([nil, SecureRandom.uuid, theirs, "not-a-uuid"].map { |id| call(client_id: id).value![:confirmedUpTo] })
        .to eq([0, 0, 0, 0])
    end

    it "isn't said by a partial pull, which includes only the mutations it names" do
      client_id = SecureRandom.uuid
      DB[:sync_clients].insert(client_id: client_id, user_id: user[:id], last_mutation_id: 7)

      message = call(cursor: pull(nil)[:to], client_id: client_id).value!

      expect(message).to include(reset: false)
      expect(message).not_to have_key(:confirmedUpTo)
    end
  end

  it "stamps a partial pull with the server's time to the millisecond" do
    cursor = pull(nil)
    now = Time.at(1_800_000_000.987654r).utc

    expect(pull(cursor[:to], now: now)[:syncedAt]).to eq("2027-01-15T08:00:00.987Z")
  end

  it "[SYNC-G-313] [SYNC-G-1108] schedules the next full sync a day ahead, less up to two hours of jitter" do
    now = Time.at(1_800_000_000)
    allow(described_class).to receive(:rand).and_return(0, 1)

    soonest = Sync::Cursor.decode(pull(nil, now: now)[:to]).full_due_at
    latest = Sync::Cursor.decode(pull(nil, now: now)[:to]).full_due_at

    expect(soonest).to eq(now + (24 * 3600))
    expect(latest).to eq(now + (22 * 3600))
  end

  it "[SYNC-G-313] resets when the full sync falls due at this very moment" do
    cursor = pull(nil)[:to]
    due = Sync::Cursor.decode(cursor).full_due_at

    expect(pull(cursor, now: due)[:reset]).to be(true)
    expect(pull(cursor, now: due - 1)[:reset]).to be(false)
  end

  it "[SYNC-G-313] checksums the user's own scope too, all but its notifications" do
    own = "user:#{user[:id]}"
    TestFactories.notification(user: user, workspace: workspace)
    objects = pull(nil, own)[:objects]

    message = call(scope: own, verify: true).value!

    expect(objects.map { |object| object[:objectType] }).to include("notification", "workspace", "member")
    expect(message[:checksum]).to eq(Sync::Checksum.of(objects.reject { |object| object[:objectType] == "notification" }))
  end

  describe "[SYNC-G-403] the mutations a partial pull confirms" do
    let(:client_id) { SecureRandom.uuid }

    def as_client(id, mutation_id)
      DB.run("SET LOCAL sync.client_id = '#{id}'")
      DB.run("SET LOCAL sync.mutation_id = '#{mutation_id}'")
    end

    # Mutation 7 comes first in the log and by object id, so it reads first
    # however the database scans the entries
    it "are only this client's, each once, in order" do
      cursor = pull(nil)[:to]
      as_client(client_id, 7)
      TestFactories.task_list(workspace: workspace, user: user, id: "00000000-0000-4000-8000-000000000001")
      TestFactories.task_list(workspace: workspace, user: user, id: "00000000-0000-4000-8000-000000000002")
      as_client(client_id, 2)
      TestFactories.task_list(workspace: workspace, user: user, id: "ffffffff-ffff-4fff-bfff-ffffffffffff")
      as_client(SecureRandom.uuid, 3)
      TestFactories.task_list(workspace: workspace, user: user)

      expect(call(cursor: cursor, client_id: client_id).value![:confirmedMutations]).to eq([2, 7])
    end

    it "leave out mutations the cursor already covers" do
      as_client(client_id, 1)
      TestFactories.task_list(workspace: workspace, user: user)
      cursor = pull(nil)[:to]
      as_client(client_id, 2)
      TestFactories.task_list(workspace: workspace, user: user)

      expect(call(cursor: cursor, client_id: client_id).value![:confirmedMutations]).to eq([2])
    end

    it "leave out the client's mutations in other scopes" do
      cursor = pull(nil)[:to]
      TestFactories.task_list(workspace: workspace, user: user)
      head = DB[:sync_scopes].where(scope: scope).get(:seq)
      DB[:sync_changes].insert(scope: "workspace:#{SecureRandom.uuid}", seq: head, object_type: "task_list",
                               object_id: SecureRandom.uuid, op: "delete", client_id: client_id, mutation_id: 1
      )

      expect(call(cursor: cursor, client_id: client_id).value![:confirmedMutations]).to eq([])
    end

    # Outside one snapshot an entry can commit after the head was read
    it "leave out mutations numbered after the head the pull reports" do
      cursor = pull(nil)[:to]
      head = DB[:sync_scopes].where(scope: scope).get(:seq)
      DB[:sync_changes].insert(scope: scope, seq: head + 1, object_type: "task_list", object_id: SecureRandom.uuid,
                               op: "delete", client_id: client_id, mutation_id: 9
      )

      expect(call(cursor: cursor, client_id: client_id).value![:confirmedMutations]).to eq([])
    end

    it "are none for a request without a valid client id" do
      cursor = pull(nil)[:to]
      as_client(client_id, 1)
      TestFactories.task_list(workspace: workspace, user: user)

      expect(call(cursor: cursor, client_id: "not-a-uuid").value![:confirmedMutations]).to eq([])
    end
  end
end
