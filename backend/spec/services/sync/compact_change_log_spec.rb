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
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).delete
    DB[:sync_scopes].where(scope: scope).update(horizon: 1_000_000)

    described_class.call(now: Time.now + (31 * 86_400))

    expect(entries).to eq([])
    expect(DB[:sync_scopes].where(scope: scope).get(:horizon)).to eq(1_000_000)
  end

  describe "the 30 days" do
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let!(:deleted_at) do
      DB[:task_lists].where(id: list[:id]).delete
      DB[:sync_changes].where(scope: scope, op: "delete").get(:changed_at)
    end

    it "keeps a deletion until they have passed" do
      described_class.call(now: deleted_at + (30 * 86_400) - 60)

      expect(entries).to eq([[list[:id], "delete"]])
    end

    it "drops a deletion once they have passed" do
      described_class.call(now: deleted_at + (30 * 86_400) + 60)

      expect(entries).to eq([])
    end
  end

  it "moves each scope's horizon past the last entry it dropped there" do
    other = TestFactories.workspace
    other_scope = "workspace:#{other[:id]}"
    lists = [workspace, workspace, other].map { |owner| TestFactories.task_list(workspace: owner, user: user) }
    lists.each { |list| DB[:task_lists].where(id: list[:id]).delete }
    last = DB[:sync_changes].where(op: "delete").to_hash_groups(:scope, :seq).transform_values(&:max)

    described_class.call(now: Time.now + (31 * 86_400))

    expect(DB[:sync_scopes].where(scope: [scope, other_scope]).to_hash(:scope, :horizon))
      .to eq(scope => last.fetch(scope), other_scope => last.fetch(other_scope))
  end

  it "reports how many expired entries of each kind it removed" do
    lists = Array.new(3) { TestFactories.task_list(workspace: workspace, user: user) }
    DB[:sync_changes].where(scope: scope, object_id: lists.first[:id]).update(client_id: SecureRandom.uuid, mutation_id: 1)
    DB[:task_lists].where(id: lists.first[:id]).update(name: "Theirs")
    lists.drop(1).each { |list| DB[:task_lists].where(id: list[:id]).delete }

    result = described_class.call(now: Time.now + (31 * 86_400))

    expect(result).to include(expired_confirmations: 1, expired_deletions: 2)
  end

  it "keeps its steps private" do
    expect(described_class).not_to respond_to(:delete_superseded)
  end

  it "reports how many entries it removed" do
    list = TestFactories.task_list(workspace: workspace, user: user)
    DB[:task_lists].where(id: list[:id]).update(name: "Renamed")

    expect(described_class.call).to eq(superseded: 1, expired_confirmations: 0, expired_deletions: 0)
  end
end
