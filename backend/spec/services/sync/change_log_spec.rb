# frozen_string_literal: true

require "spec_helper"

# The change-log triggers are deferred to commit, and specs never commit
# (DatabaseCleaner rolls each one back), so every example here fires them
# immediately instead.
RSpec.describe Sync::ChangeLog do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:membership) { WorkspaceMembership.find_by_workspace_and_user(workspace[:id], user[:id]) }
  let(:scope) { "workspace:#{workspace[:id]}" }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
  end

  def entries(scope_name = scope)
    DB[:sync_changes].where(scope: scope_name).order(:seq).all
  end

  def head(scope_name = scope)
    DB[:sync_scopes].where(scope: scope_name).get(:seq) || 0
  end

  describe "the triggers" do
    it "numbers each scope's changes in order" do
      before = head
      list = TestFactories.task_list(workspace: workspace, user: user)
      TestFactories.task_item(task_list: list, user: user)

      expect(entries.last(2).map { |e| [e[:object_type], e[:op], e[:seq]] })
        .to eq([["task_list", "upsert", before + 1], ["task_item", "upsert", before + 2]])
    end

    it "keeps a separate counter per scope" do
      other = TestFactories.workspace
      before = head

      TestFactories.task_list(workspace: other, user: user)

      expect(head).to eq(before)
      expect(entries("workspace:#{other[:id]}").map { |e| e[:object_type] }).to include("task_list")
    end

    it "fills a child row's workspace from its parent" do
      event = TestFactories.event(workspace: workspace, user: user)
      roster = TestFactories.chore_roster(event: event, user: user)
      chore = TestFactories.chore(chore_roster: roster)

      expect(DB[:chores].where(id: chore[:id]).get(:workspace_id)).to eq(workspace[:id])
    end

    it "logs a deletion" do
      list = TestFactories.task_list(workspace: workspace, user: user)
      DB[:task_lists].where(id: list[:id]).delete

      expect(entries.last).to include(object_type: "task_list", object_id: list[:id], op: "delete")
    end

    it "logs changes no service broadcast, such as a cascaded delete" do
      list = TestFactories.task_list(workspace: workspace, user: user)
      item = TestFactories.task_item(task_list: list, user: user)

      DB[:task_lists].where(id: list[:id]).delete

      expect(entries.map { |e| [e[:object_id], e[:op]] }).to include([item[:id], "delete"])
    end

    it "tags a change with the mutation that caused it" do
      client_id = SecureRandom.uuid
      DB.run("SET LOCAL sync.client_id = '#{client_id}'")
      DB.run("SET LOCAL sync.mutation_id = '7'")

      TestFactories.task_list(workspace: workspace, user: user)

      expect(entries.last).to include(client_id: client_id, mutation_id: 7)
    end

    it "logs memberships in the workspace and in the member's own scope" do
      newcomer = TestFactories.user
      TestFactories.workspace_membership(workspace: workspace, user: newcomer)

      expect(entries("user:#{newcomer[:id]}").map { |e| e[:object_type] }.uniq).to eq(%w[member workspace])
      expect(entries.last(2).map { |e| e[:object_type] }).to contain_exactly("member", "workspace")
    end

    it "logs workspace changes in every member's own scope, for their workspace list" do
      DB[:workspaces].where(id: workspace[:id]).update(name: "Renamed")

      expect(entries("user:#{user[:id]}").last).to include(object_type: "workspace", object_id: workspace[:id])
    end

    it "brings a new member the workspace itself, and takes it away when they leave" do
      newcomer = TestFactories.user
      joined = TestFactories.workspace_membership(workspace: workspace, user: newcomer)
      DB[:workspace_memberships].where(id: joined[:id]).delete

      expect(entries("user:#{newcomer[:id]}").map { |e| [e[:object_type], e[:op]] }.uniq)
        .to eq([%w[member upsert], %w[workspace upsert], %w[member delete], %w[workspace delete]])
    end

    it "[SYNC-G-315] logs an object again when a row its serialised fields read changes" do
      event = TestFactories.event(workspace: workspace, user: user)
      after = head
      TestFactories.expense(event: event, user: user)

      changed = described_class.changes_since(scope: scope, after: after, to: head).map { |c| c[:object_type] }
      expect(changed).to contain_exactly("event", "expense")
    end

    it "logs notifications in the user's scope" do
      TestFactories.notification(user: user, workspace: workspace)

      expect(entries("user:#{user[:id]}").last[:object_type]).to eq("notification")
    end
  end

  describe ".changes_since" do
    it "returns the latest entry per object after the cursor" do
      list = TestFactories.task_list(workspace: workspace, user: user)
      after = head
      DB[:task_lists].where(id: list[:id]).update(name: "Renamed")
      DB[:task_lists].where(id: list[:id]).update(name: "Renamed again")

      changes = described_class.changes_since(scope: scope, after: after, to: head)

      expect(changes.map { |c| [c[:object_id], c[:op]] }).to eq([[list[:id], "upsert"]])
    end

    it "returns nothing at the head" do
      TestFactories.task_list(workspace: workspace, user: user)

      expect(described_class.changes_since(scope: scope, after: head, to: head)).to eq([])
    end
  end

  describe ".changes_since, bounded" do
    it "leaves out entries numbered after `to`" do
      list = TestFactories.task_list(workspace: workspace, user: user)
      after = head
      DB[:task_lists].where(id: list[:id]).update(name: "Renamed")
      to = head
      later = TestFactories.task_list(workspace: workspace, user: user)

      changes = described_class.changes_since(scope: scope, after: after, to: to)

      expect(changes.map { |c| c[:object_id] }).to eq([list[:id]])
      expect(described_class.changes_since(scope: scope, after: to, to: head).map { |c| c[:object_id] })
        .to eq([later[:id]])
    end

    it "takes an object's latest entry, not its first" do
      list = TestFactories.task_list(workspace: workspace, user: user)
      after = head
      DB[:task_lists].where(id: list[:id]).update(name: "Renamed")
      DB[:task_lists].where(id: list[:id]).delete

      expect(described_class.changes_since(scope: scope, after: after, to: head).map { |c| c[:op] }).to eq(["delete"])
    end
  end

  describe ".head" do
    it "is 0 for a scope with no changes yet, and the latest number otherwise" do
      expect(described_class.head(scope: "workspace:#{SecureRandom.uuid}")).to eq(0)

      TestFactories.task_list(workspace: workspace, user: user)

      expect(described_class.head(scope: scope)).to eq(entries.last[:seq])
    end
  end

  describe ".catch_up, more" do
    def as_client(client_id, mutation_id)
      DB.run("SET LOCAL sync.client_id = '#{client_id}'")
      DB.run("SET LOCAL sync.mutation_id = '#{mutation_id}'")
    end

    def without_client
      DB.run("RESET sync.client_id")
      DB.run("RESET sync.mutation_id")
    end

    it "says where it started and nothing more" do
      after = head

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result).to eq(from: after, to: after, objects: [], deleted: [], mutations: [], changed_by: {})
    end

    # Outside one snapshot an entry can commit after the head was read; the
    # cursor sent must cover exactly what was sent
    it "sends nothing numbered after the head it reports" do
      after = head
      list = TestFactories.task_list(workspace: workspace, user: user)
      to = head
      DB[:sync_changes].insert(scope: scope, seq: to + 1, object_type: "task_list", object_id: SecureRandom.uuid,
                               op: "delete"
      )

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:to]).to eq(to)
      expect(result[:objects].map { |o| o[:id] }).to eq([list[:id]])
      expect(result[:deleted]).to eq([])
    end

    it "[SYNC-G-1004] names the user whose client made each latest change, and nobody for the rest" do
      DB[:sync_clients].insert(client_id: (client_id = SecureRandom.uuid), user_id: user[:id])
      after = head
      as_client(client_id, 1)
      theirs = TestFactories.task_list(workspace: workspace, user: user)
      without_client
      nobodys = TestFactories.task_list(workspace: workspace, user: user)
      DB[:task_lists].where(id: nobodys[:id]).update(name: "By a job")

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:changed_by]).to eq(theirs[:id] => user[:id])
    end

    it "reports each mutation once, and none for changes no client made" do
      after = head
      client_id = SecureRandom.uuid
      as_client(client_id, 4)
      TestFactories.task_list(workspace: workspace, user: user)
      TestFactories.task_list(workspace: workspace, user: user)
      without_client
      TestFactories.task_list(workspace: workspace, user: user)

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:mutations]).to eq([{ clientId: client_id, mutationId: 4 }])
    end
  end

  describe ".catch_up" do
    it "serialises current rows and lists deletions, with the new head" do
      gone = TestFactories.task_list(workspace: workspace, user: user)
      after = head
      kept = TestFactories.task_list(workspace: workspace, user: user, name: "Groceries")
      DB[:task_lists].where(id: gone[:id]).delete

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:objects].map { |o| [o[:objectType], o[:id], o[:name]] })
        .to eq([["taskList", kept[:id].to_s, "Groceries"]])
      expect(result[:deleted]).to eq([{ objectType: "taskList", id: gone[:id].to_s }])
      expect(result[:to]).to eq(head)
    end

    # A workspace snapshot holds only pending invites, so the checksum
    # leaves an accepted one out too
    it "sends a pending invite as an object" do
      invite = TestFactories.workspace_invite(workspace: workspace, invited_by: user)
      after = head
      DB[:workspace_invites].where(id: invite[:id]).update(updated_at: Time.now + 1)

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:objects].map { |o| [o[:objectType], o[:id]] }).to eq([["workspaceInvite", invite[:id]]])
      expect(result[:deleted]).to eq([])
    end

    it "sends an accepted invite as a deletion" do
      invite = TestFactories.workspace_invite(workspace: workspace, invited_by: user)
      after = head
      DB[:workspace_invites].where(id: invite[:id]).update(accepted_at: Time.now)

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:objects]).to be_empty
      expect(result[:deleted]).to eq([{ objectType: "workspaceInvite", id: invite[:id].to_s }])
    end

    it "reports which mutations the changes carry" do
      after = head
      client_id = SecureRandom.uuid
      DB.run("SET LOCAL sync.client_id = '#{client_id}'")
      DB.run("SET LOCAL sync.mutation_id = '3'")
      TestFactories.task_list(workspace: workspace, user: user)

      result = described_class.catch_up(scope: scope, after: after, membership: membership)

      expect(result[:mutations]).to eq([{ clientId: client_id, mutationId: 3 }])
    end
  end

  # Phase A's acceptance test (doc/sync/protocol-redesign.md, Shipping):
  # catch-up from the log returns what today's timestamp catch-up returns.
  describe "against Sync::WorkspaceSync" do
    it "returns the same changes" do
      event = TestFactories.event(workspace: workspace, user: user)
      list = TestFactories.task_list(workspace: workspace, user: user)
      doomed = TestFactories.task_item(task_list: list, user: user)
      # One spec is one transaction, so every row carries the same
      # updated_at; backdate the rows that exist "before" the cursor.
      %i[events task_lists task_items].each do |t|
        DB.run("ALTER TABLE #{t} DISABLE TRIGGER update_#{t}_updated_at")
        DB[t].update(updated_at: Time.now - 86_400)
        DB.run("ALTER TABLE #{t} ENABLE TRIGGER update_#{t}_updated_at")
      end
      since = Time.now
      after = head

      TestFactories.task_item(task_list: list, user: user)
      DB[:events].where(id: event[:id]).update(name: "Renamed")
      roster = TestFactories.chore_roster(event: event, user: user)
      TestFactories.chore(chore_roster: roster)
      TaskLists::DeleteItem.call(task_list_id: list[:id], task_item_id: doomed[:id], membership: membership)

      from_log = described_class.catch_up(scope: scope, after: after, membership: membership)
      from_timestamps = Sync::WorkspaceSync.call(workspace_id: workspace[:id], since: since, membership: membership)

      always_sent = %w[workspace member]
      ids = ->(objects) { objects.reject { |o| always_sent.include?(o[:objectType]) }.map { |o| [o[:objectType], o[:id]] }.sort }
      expect(ids.call(from_log[:objects])).to eq(ids.call(from_timestamps[:objects]))
      expect(from_log[:deleted]).to eq(from_timestamps[:deleted])
    end
  end
end
