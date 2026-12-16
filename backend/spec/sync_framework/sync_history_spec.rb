# frozen_string_literal: true

require "spec_helper"

RSpec.describe SyncHistory do
  it "knows how to make every synced type" do
    expect(described_class::WAYS.keys).to match_array(ObjectRegistry::TYPES.map(&:key))
  end

  def seeded
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    workspace = TestFactories.workspace
    viewer = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: viewer, role: "owner")
    history = described_class.new(workspace: workspace, viewer: viewer)
    history.seed
    { workspace: workspace, history: history }
  end

  it "knows how to take out of its scope every type whose state can" do
    leaving = ObjectRegistry::TYPES.select { |entry| Object.const_get(entry.model).respond_to?(:synced?) }

    expect(described_class::LEAVES.keys).to match_array(leaving.map(&:key))
  end

  it "takes a row out of its scope" do
    world = seeded

    world[:history].run([:leave_scope, "workspace_invite", 0])

    first = DB[:workspace_invites].where(workspace_id: world[:workspace][:id]).order(:id).get(:id)
    expect(WorkspaceInvite.synced?(WorkspaceInvite.find(first))).to be(false)
  end

  it "makes every type in its seed world" do
    workspace = seeded[:workspace]

    children = ObjectRegistry::TYPES.reject { |entry| entry.key == "workspace" }
    missing = children.select do |entry|
      DB[Object.const_get(entry.model).table_name].where(workspace_id: workspace[:id]).empty?
    end
    expect(missing.map(&:key)).to eq([])
  end
end
