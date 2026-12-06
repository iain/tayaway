# frozen_string_literal: true

require "spec_helper"

RSpec.describe SyncHistory do
  it "knows how to make every synced type" do
    expect(described_class::WAYS.keys).to match_array(ObjectRegistry::TYPES.map(&:key))
  end

  it "makes every type in its seed world" do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    workspace = TestFactories.workspace
    viewer = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: viewer, role: "owner")

    described_class.new(workspace: workspace, viewer: viewer).seed

    children = ObjectRegistry::TYPES.reject { |entry| entry.key == "workspace" }
    missing = children.select do |entry|
      DB[Object.const_get(entry.model).table_name].where(workspace_id: workspace[:id]).empty?
    end
    expect(missing.map(&:key)).to eq([])
  end
end
