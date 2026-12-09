# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskLists::UpdateItem do
  it "returns failure when item not found" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)

    result = described_class.call(task_list_id: list[:id], task_item_id: SecureRandom.uuid, membership: membership, completed: true)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Task item not found")
  end

  it "returns failure when item does not belong to list" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list1 = TestFactories.task_list(workspace: workspace, user: user)
    list2 = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list2, user: user)

    result = described_class.call(task_list_id: list1[:id], task_item_id: item[:id], membership: membership, completed: true)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Item does not belong to this list")
  end

  it "marks item as completed" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user)

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, completed: true)

    expect(result.success?).to be true
    updated_item = result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    expect(updated_item[:completedAt]).not_to be_nil
  end

  it "marks item as not completed" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user, completed_at: Time.now)

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, completed: false)

    expect(result.success?).to be true
    updated_item = result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    expect(updated_item[:completedAt]).to be_nil
  end

  it "returns failure when content is too long" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user, content: "Old content")

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, content: "a" * 501)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Content is too long (maximum 500 characters)")
    expect(result.failure.http_status).to eq(400)
  end

  it "updates item content" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user, content: "Old content")

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, content: "New content")

    expect(result.success?).to be true
    updated_item = result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    expect(updated_item[:content]).to eq("New content")
  end

  describe "[SYNC-G-501] moving an item, whose list and position change together" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:from) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:to) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: from, user: user, position: 1.0) }

    it "[SYNC-G-507] moves the item to the other list at the position it was given, in one change" do
      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: to[:id], position: 7.5
      )

      expect(result.success?).to be true
      row = DB[:task_items].where(id: item[:id]).first
      expect([row[:task_list_id], row[:position]]).to eq([to[:id], 7.5])
    end

    it "[SYNC-G-507] refuses a move without a position, which would keep the old list's" do
      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: to[:id]
      )

      expect(result.failure.message).to eq("A moved item needs a position in its new list")
      expect(DB[:task_items].where(id: item[:id]).get(:task_list_id)).to eq(from[:id])
    end
  end
end
