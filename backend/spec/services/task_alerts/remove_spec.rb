# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskAlerts::Remove do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:partner) { TestFactories.user }
  let(:membership) do
    WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
  end
  let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
  let(:item) { TestFactories.task_item(task_list: list, user: user) }

  def alert_for(person)
    id = SecureRandom.uuid
    DB[:task_alerts].insert(
      id: id, user_id: person[:id], workspace_id: workspace[:id], task_item_id: item[:id],
      trigger: Sequel.pg_jsonb({ "@type" => "OffsetTrigger", "offset" => "-PT15M", "relativeTo" => "end" })
    )
    id
  end

  it "removes the member's own reminder and leaves the partner's" do
    membership
    TestFactories.workspace_membership(workspace: workspace, user: partner)
    mine = alert_for(user)
    theirs = alert_for(partner)

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership)

    expect(result.value!).to eq({ deleted: [{ objectType: "taskAlert", id: mine }] })
    expect(DB[:task_alerts].select_map(:id)).to eq([theirs])
  end

  it "refuses a task in another workspace" do
    other_list = TestFactories.task_list(workspace: TestFactories.workspace)
    other_item = TestFactories.task_item(task_list: other_list)

    result = described_class.call(task_list_id: other_list[:id], task_item_id: other_item[:id], membership: membership)

    expect(result.failure.message).to eq("Task list not found")
  end

  it "is done already when there's no reminder" do
    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership)

    expect(result.value!).to eq({ deleted: [] })
  end
end
