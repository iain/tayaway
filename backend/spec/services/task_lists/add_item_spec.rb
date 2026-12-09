# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskLists::AddItem do
  it "returns failure when content is missing" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)

    result = described_class.call(task_list_id: list[:id], membership: membership, content: nil)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Content is required")
  end

  it "returns failure when content is too long" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)

    result = described_class.call(task_list_id: list[:id], membership: membership, content: "a" * 501)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Content is too long (maximum 500 characters)")
    expect(result.failure.http_status).to eq(400)
  end

  it "returns failure when task list not found" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    result = described_class.call(task_list_id: SecureRandom.uuid, membership: membership, content: "Do thing")

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Task list not found")
  end

  it "adds item to the task list" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)

    result = described_class.call(task_list_id: list[:id], membership: membership, content: "Buy milk")

    expect(result.success?).to be true
    item = result.value![:objects].find { |o| o[:objectType] == "taskItem" }
    expect(item[:content]).to eq("Buy milk")
    expect(item[:completedAt]).to be_nil
  end

  it "[SYNC-G-203] refuses an id another item has, and shows nothing of it" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    theirs = TestFactories.task_item(task_list: TestFactories.task_list(workspace: TestFactories.workspace), content: "Their secret")

    result = described_class.call(task_list_id: list[:id], membership: membership, content: "Buy milk", id: theirs[:id])

    expect(result.failure.code).to eq(:conflict)
    expect(DB[:task_items].where(id: theirs[:id]).get(:content)).to eq("Their secret")
  end
end
