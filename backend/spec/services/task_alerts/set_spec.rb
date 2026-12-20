# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskAlerts::Set do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:membership) do
    WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
  end
  let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
  let(:item) { TestFactories.task_item(task_list: list, user: user) }

  def trigger(offset)
    { "@type" => "OffsetTrigger", "offset" => offset, "relativeTo" => "end" }
  end

  def set(offset, id: SecureRandom.uuid, task_item_id: item[:id], as: membership)
    described_class.call(
      task_list_id: list[:id], task_item_id: task_item_id, membership: as, id: id, trigger: trigger(offset)
    )
  end

  it "sets the member's reminder, as a JSCalendar OffsetTrigger from the due date" do
    id = SecureRandom.uuid

    result = set("-PT15M", id: id)

    alert = result.value![:objects].find { |o| o[:objectType] == "taskAlert" }
    expect(alert).to include(
      id: id, userId: user[:id], taskItemId: item[:id], workspaceId: workspace[:id],
      trigger: { "@type" => "OffsetTrigger", "offset" => "-PT15M", "relativeTo" => "end" }
    )
  end

  it "keeps one reminder per member and task, changing its trigger" do
    first_id = SecureRandom.uuid
    set("-PT15M", id: first_id)

    result = set("-PT1H")

    alert = result.value![:objects].find { |o| o[:objectType] == "taskAlert" }
    expect(alert).to include(id: first_id, trigger: include("offset" => "-PT1H"))
    expect(DB[:task_alerts].where(task_item_id: item[:id]).count).to eq(1)
  end

  it "keeps the reminder another device set first, dropping the id this one made up" do
    first_id = SecureRandom.uuid
    set("-PT15M", id: first_id)
    second_id = SecureRandom.uuid

    result = set("-PT1H", id: second_id)

    expect(result.value![:objects]).to include(include(id: first_id, trigger: include("offset" => "-PT1H")))
    expect(result.value![:deleted]).to eq([{ objectType: "taskAlert", id: second_id }])
  end

  it "refuses an id that another reminder has" do
    other_item = TestFactories.task_item(task_list: list, user: user)
    taken = SecureRandom.uuid
    set("-PT15M", id: taken, task_item_id: other_item[:id])

    result = set("-PT1H", id: taken)

    expect(result.failure.code).to eq(:conflict)
    expect(DB[:task_alerts].where(task_item_id: item[:id]).count).to eq(0)
  end

  it "gives each member their own reminder on a shared task" do
    partner = TestFactories.user
    partner_membership = WorkspaceMembership.find(
      TestFactories.workspace_membership(workspace: workspace, user: partner)[:id]
    )
    set("-PT15M")

    set("-P1D", as: partner_membership)

    expect(DB[:task_alerts].where(task_item_id: item[:id]).select_map(:user_id)).to contain_exactly(user[:id], partner[:id])
  end

  it "accepts the offsets a due date can have" do
    %w[PT0S -PT5M -PT1H30M -P1D -P1W PT9H -P1DT15H -PT15H].each do |offset|
      expect(set(offset)).to be_success, offset
    end
  end

  it "refuses a trigger that isn't an offset from the due date" do
    [
      { "@type" => "AbsoluteTrigger", "when" => "2027-01-15T09:00:00Z" },
      { "@type" => "OffsetTrigger", "offset" => "-PT15M", "relativeTo" => "start" },
      { "@type" => "OffsetTrigger", "offset" => "-PT15M" },
      { "@type" => "OffsetTrigger", "offset" => "fifteen minutes", "relativeTo" => "end" },
      { "@type" => "OffsetTrigger", "offset" => "P", "relativeTo" => "end" },
      { "@type" => "OffsetTrigger", "offset" => "-PT", "relativeTo" => "end" },
      { "@type" => "OffsetTrigger", "offset" => "-P1Y", "relativeTo" => "end" },
      { "@type" => "OffsetTrigger", "offset" => "-P365D", "relativeTo" => "end" },
      "-PT15M",
      nil
    ].each do |bad|
      result = described_class.call(
        task_list_id: list[:id], task_item_id: item[:id], membership: membership, id: SecureRandom.uuid, trigger: bad
      )
      expect(result.failure&.message).to eq("Remind me must be an offset from the due date, like -PT15M"), bad.inspect
    end
  end

  it "refuses a task in another list" do
    other_list = TestFactories.task_list(workspace: workspace, user: user)
    other_item = TestFactories.task_item(task_list: other_list, user: user)

    result = set("-PT15M", task_item_id: other_item[:id])

    expect(result.failure.message).to eq("Item does not belong to this list")
  end

  it "refuses a task the member can't see" do
    other_workspace = TestFactories.workspace
    other_list = TestFactories.task_list(workspace: other_workspace)
    other_item = TestFactories.task_item(task_list: other_list)

    result = described_class.call(
      task_list_id: other_list[:id], task_item_id: other_item[:id], membership: membership,
      id: SecureRandom.uuid, trigger: trigger("-PT15M")
    )

    expect(result).to be_failure
    expect(DB[:task_alerts].count).to eq(0)
  end
end
