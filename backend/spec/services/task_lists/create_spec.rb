# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskLists::Create do
  it "returns failure when name is missing" do
    user = TestFactories.user
    workspace = TestFactories.workspace
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    result = described_class.call(workspace_id: workspace[:id], membership: membership, name: nil)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Name is required")
  end

  it "returns failure when name is empty" do
    user = TestFactories.user
    workspace = TestFactories.workspace
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    result = described_class.call(workspace_id: workspace[:id], membership: membership, name: "")

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Name is required")
  end

  it "creates task list and returns success" do
    user = TestFactories.user
    workspace = TestFactories.workspace
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    result = described_class.call(workspace_id: workspace[:id], membership: membership, name: "Shopping")

    expect(result.success?).to be true
    list = result.value![:objects].find { |o| o[:objectType] == "taskList" }
    expect(list[:name]).to eq("Shopping")
  end

  it "uses client-provided id when given" do
    user = TestFactories.user
    workspace = TestFactories.workspace
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    client_id = SecureRandom.uuid

    result = described_class.call(workspace_id: workspace[:id], membership: membership, name: "My List", id: client_id)

    expect(result.success?).to be true
    list = result.value![:objects].find { |o| o[:objectType] == "taskList" }
    expect(list[:id]).to eq(client_id)
  end

  # A resend gets its stored outcome before it reaches the service
  # (SyncMutation), so a taken id is never a replay
  it "[SYNC-G-203] refuses an id another list has, and shows nothing of it" do
    user = TestFactories.user
    workspace = TestFactories.workspace
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    theirs = TestFactories.task_list(workspace: TestFactories.workspace, name: "Their secret list")

    result = described_class.call(workspace_id: workspace[:id], membership: membership, name: "My List", id: theirs[:id])

    expect(result.failure.code).to eq(:conflict)
    expect(result.failure.message).to eq("Something with this id already exists")
    expect(DB[:task_lists].where(id: theirs[:id]).get(:name)).to eq("Their secret list")
  end
end
