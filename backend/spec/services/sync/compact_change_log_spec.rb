# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::CompactChangeLog do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:scope) { "workspace:#{workspace[:id]}" }

  before { DB.run("SET CONSTRAINTS ALL IMMEDIATE") }

  def entries
    DB[:sync_changes].where(scope: scope, object_type: "task_list").order(:seq).select_map(%i[object_id op])
  end

  it "keeps only the latest entry per object" do
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).update(name: "Renamed")

    described_class.call

    expect(entries).to eq([[list[:id], "upsert"]])
  end

  it "keeps deletion entries for 30 days" do
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).delete

    described_class.call(now: Time.now + (29 * 86_400))

    expect(entries).to eq([[list[:id], "delete"]])
  end

  it "drops older deletion entries and moves the horizon past them" do
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).delete
    deleted_at = DB[:sync_changes].where(scope: scope, op: "delete").get(:seq)

    described_class.call(now: Time.now + (31 * 86_400))

    expect(entries).to eq([])
    expect(DB[:sync_scopes].where(scope: scope).get(:horizon)).to eq(deleted_at)
  end

  # A pull confirms a client's mutations from the entries in its range, so
  # an entry carrying one stays as long as a cursor before it can be served
  context "with a superseded entry that confirms a client's mutation [SYNC-G-403]" do
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let!(:confirmed_at) do
      DB[:sync_changes].where(scope: scope, object_id: list[:id])
                       .returning(:seq).update(client_id: SecureRandom.uuid, mutation_id: 1).first[:seq]
    end

    before { DB[:task_lists].where(id: list[:id]).update(name: "Theirs") }

    it "is kept for 30 days" do
      described_class.call(now: Time.now + (29 * 86_400))

      expect(entries).to eq([[list[:id], "upsert"], [list[:id], "upsert"]])
    end

    it "is dropped after that, moving the horizon past it" do
      described_class.call(now: Time.now + (31 * 86_400))

      expect(entries).to eq([[list[:id], "upsert"]])
      expect(DB[:sync_scopes].where(scope: scope).get(:horizon)).to eq(confirmed_at)
    end
  end

  # A mutation that touches its object twice, as a broadcast does
  it "[SYNC-G-403] drops a superseded entry at once when the newer entry confirms the same mutation" do
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).update(name: "Mine")
    DB[:sync_changes].where(scope: scope, object_id: list[:id]).update(client_id: SecureRandom.uuid, mutation_id: 1)

    described_class.call

    expect(entries).to eq([[list[:id], "upsert"]])
    expect(DB[:sync_scopes].where(scope: scope).get(:horizon)).to eq(0)
  end

  it "never moves the horizon back" do
    TestFactories.task_list(workspace: workspace, user: user)
    DB[:sync_scopes].where(scope: scope).update(horizon: 1_000)

    described_class.call(now: Time.now + (31 * 86_400))

    expect(DB[:sync_scopes].where(scope: scope).get(:horizon)).to eq(1_000)
  end

  it "reports how many entries it removed" do
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).update(name: "Renamed")

    expect(described_class.call).to eq(superseded: 1, expired_confirmations: 0, expired_deletions: 0)
  end
end
