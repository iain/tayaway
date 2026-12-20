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

  it "[SYNC-G-503] keeps both of two members' additions to one list, each as its own item after the others" do
    workspace = TestFactories.workspace
    users = Array.new(2) { TestFactories.user }
    memberships = users.map do |user|
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    list = TestFactories.task_list(workspace: workspace, user: users.first)
    TestFactories.task_item(task_list: list, user: users.first, position: 2.5)
    ids = Array.new(2) { SecureRandom.uuid }

    results = memberships.zip(ids, %w[Tent Stove]).map do |membership, id, content|
      described_class.call(task_list_id: list[:id], membership: membership, content: content, id: id)
    end

    expect(DB[:task_items].where(id: ids).select_map(%i[created_at updated_at])).to all(satisfy { |(created, updated)| created == updated })
    expect(results.map { |result| result.value![:objects].first[:permissions] }).to all(include(:edit))
    rows = DB[:task_items].where(id: ids).order(:position).select_map(%i[id task_list_id user_id content position completed_at])
    expect(rows).to eq([[ids[0], list[:id], users[0][:id], "Tent", 3.5, nil], [ids[1], list[:id], users[1][:id], "Stove", 4.5, nil]])
    expect(results.map { |result| result.value![:objects].map { |object| object.slice(:objectType, :id, :position) } })
      .to eq([[{ objectType: "taskItem", id: ids[0], position: 3.5 }], [{ objectType: "taskItem", id: ids[1], position: 4.5 }]])
  end

  it "records the addition in the audit log" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership = WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    id = SecureRandom.uuid

    described_class.call(task_list_id: list[:id], membership: membership, content: "Tent", id: id)

    expect(DB[:audit_log_entries].select_map(%i[service subject_type subject_id actor_user_id outcome]))
      .to eq([["TaskLists::AddItem", "task_item", id, user[:id], "success"]])
  end

  it "[SYNC-G-503] gives an addition without an id one of its own" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership = WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)

    2.times { described_class.call(task_list_id: list[:id], membership: membership, content: "Tent") }

    expect(DB[:task_items].where(task_list_id: list[:id]).select_map(:position)).to contain_exactly(1.0, 2.0)
  end

  describe "assignee" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) { WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id]) }
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }

    it "adds the item assigned to a member" do
      result = described_class.call(task_list_id: list[:id], membership: membership, content: "Tent", assignee_user_id: user[:id])

      item = result.value![:objects].find { |o| o[:objectType] == "taskItem" }
      expect(item).to include(assigneeUserId: user[:id])
    end

    it "refuses someone who isn't a member of the workspace" do
      outsider = TestFactories.user

      result = described_class.call(task_list_id: list[:id], membership: membership, content: "Tent", assignee_user_id: outsider[:id])

      expect(result.failure.message).to eq("Assignee must be a member of this workspace")
      expect(DB[:task_items].where(task_list_id: list[:id]).count).to eq(0)
    end
  end
end
