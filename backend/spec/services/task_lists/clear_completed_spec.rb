# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskLists::ClearCompleted do
  it "returns failure when task list not found" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    result = described_class.call(task_list_id: SecureRandom.uuid, membership: membership)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Task list not found")
  end

  it "does nothing when no completed items" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    TestFactories.task_item(task_list: list, user: user)

    result = described_class.call(task_list_id: list[:id], membership: membership)

    expect(result.success?).to be true
    expect(result.value![:deleted]).to eq([])
    expect(DB[:task_items].where(task_list_id: list[:id]).count).to eq(1)
  end

  it "deletes all completed items" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item1 = TestFactories.task_item(task_list: list, user: user, completed_at: Time.now)
    item2 = TestFactories.task_item(task_list: list, user: user, completed_at: Time.now)
    TestFactories.task_item(task_list: list, user: user) # not completed

    result = described_class.call(task_list_id: list[:id], membership: membership)

    expect(result.success?).to be true
    expect(result.value![:deleted].map { |d| d[:id] }).to contain_exactly(item1[:id], item2[:id])
    expect(DB[:task_items].where(task_list_id: list[:id]).count).to eq(1)
  end

  describe "with the ids the member saw" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) { WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id]) }
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }

    it "deletes only those, so tasks hidden from them stay" do
      shown = TestFactories.task_item(task_list: list, user: user, completed_at: Time.now)
      hidden = TestFactories.task_item(task_list: list, user: user, completed_at: Time.now)

      result = described_class.call(task_list_id: list[:id], membership: membership, ids: [shown[:id]])

      expect(result.value![:deleted].map { |d| d[:id] }).to eq([shown[:id]])
      expect(DB[:task_items].where(id: hidden[:id]).count).to eq(1)
    end

    it "keeps one that isn't completed any more, or is in another list" do
      reopened = TestFactories.task_item(task_list: list, user: user)
      elsewhere = TestFactories.task_item(task_list: TestFactories.task_list(workspace: workspace, user: user),
                                          user: user, completed_at: Time.now
      )

      result = described_class.call(task_list_id: list[:id], membership: membership,
                                    ids: [reopened[:id], elsewhere[:id], "not-a-uuid"]
      )

      expect(result.value![:deleted]).to eq([])
      expect(DB[:task_items].where(id: [reopened[:id], elsewhere[:id]]).count).to eq(2)
    end
  end
end
