# frozen_string_literal: true

require "spec_helper"

RSpec.describe Workspaces::Update do
  let(:workspace) { TestFactories.workspace(name: "Alpha") }
  let(:owner) { TestFactories.user }
  let(:owner_membership) do
    WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: owner, role: "owner")[:id])
  end

  it "renames the workspace and changes its timezone" do
    result = described_class.call(
      workspace_id: workspace[:id], membership: owner_membership,
      name: "Alpha Renamed", timezone: "Pacific/Auckland"
    )

    expect(result).to be_success
    row = DB[:workspaces].where(id: workspace[:id]).first
    expect(row[:name]).to eq("Alpha Renamed")
    expect(row[:timezone]).to eq("Pacific/Auckland")
  end

  # PATCH semantics: the settings form saves one section at a time, so an
  # omitted field must not blank out what's stored.
  it "leaves omitted fields alone" do
    described_class.call(
      workspace_id: workspace[:id], membership: owner_membership, name: nil, timezone: "Pacific/Auckland"
    )

    row = DB[:workspaces].where(id: workspace[:id]).first
    expect(row[:name]).to eq("Alpha")
    expect(row[:timezone]).to eq("Pacific/Auckland")
  end

  it "switches areas off and on" do
    described_class.call(workspace_id: workspace[:id], membership: owner_membership, features: ["tasks"])
    expect(DB[:workspaces].where(id: workspace[:id]).get(:features)).to eq(["tasks"])

    described_class.call(workspace_id: workspace[:id], membership: owner_membership, features: %w[tasks events])
    expect(DB[:workspaces].where(id: workspace[:id]).get(:features)).to eq(%w[events tasks])
  end

  it "keeps at least one known area on" do
    none = described_class.call(workspace_id: workspace[:id], membership: owner_membership, features: [])
    expect(none.failure.message).to eq("Keep at least one area on")

    unknown = described_class.call(workspace_id: workspace[:id], membership: owner_membership, features: ["polls"])
    expect(unknown.failure.message).to eq("Unknown area: polls")

    not_a_list = described_class.call(workspace_id: workspace[:id], membership: owner_membership, features: "tasks")
    expect(not_a_list.failure.message).to eq("Areas must be a list")

    expect(DB[:workspaces].where(id: workspace[:id]).get(:features)).to eq(%w[events tasks])
  end

  it "refuses a plain member" do
    member = WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, role: "member")[:id])

    result = described_class.call(
      workspace_id: workspace[:id], membership: member, name: "Nope", timezone: nil
    )

    expect(result.failure.http_status).to eq(403)
    expect(DB[:workspaces].where(id: workspace[:id]).get(:name)).to eq("Alpha")
  end

  it "moves the workspace's reminders with its time zone" do
    allow(TaskAlerts::Schedule).to receive(:for_workspace)

    described_class.call(workspace_id: workspace[:id], membership: owner_membership, timezone: "Pacific/Auckland")
    described_class.call(workspace_id: workspace[:id], membership: owner_membership, name: "Beta")

    expect(TaskAlerts::Schedule).to have_received(:for_workspace).with(workspace[:id]).once
  end

  it "validates the name and the timezone" do
    blank = described_class.call(
      workspace_id: workspace[:id], membership: owner_membership, name: " ", timezone: nil
    )
    expect(blank.failure.message).to eq("Name is required")

    bad_zone = described_class.call(
      workspace_id: workspace[:id], membership: owner_membership, name: nil, timezone: "Mars/Olympus"
    )
    expect(bad_zone.failure.message).to eq("Unknown timezone")

    expect(DB[:workspaces].where(id: workspace[:id]).get(:name)).to eq("Alpha")
  end
end
