# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskAlerts::Send do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:list) { TestFactories.task_list(workspace: workspace, user: user, name: "Home") }
  let(:item) { TestFactories.task_item(task_list: list, user: user, content: "Book the vet") }
  let(:alert_id) { SecureRandom.uuid }
  let(:scheduled_for) { TZInfo::Timezone.get("Europe/Amsterdam").local_to_utc(Time.utc(2099, 5, 4, 9, 15)).iso8601 }

  before do
    TestFactories.workspace_membership(workspace: workspace, user: user)
    DB[:task_items].where(id: item[:id]).update(due: "2099-05-04T09:30:00")
    DB[:task_alerts].insert(
      id: alert_id, user_id: user[:id], workspace_id: workspace[:id], task_item_id: item[:id],
      trigger: Sequel.pg_jsonb({ "@type" => "OffsetTrigger", "offset" => "-PT15M", "relativeTo" => "end" })
    )
    allow(Notifications::Dispatch).to receive(:call)
  end

  it "reminds the person who set it, naming the task and its list" do
    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    expect(Notifications::Dispatch).to have_received(:call).with(
      kind: :task_reminder,
      user_id: user[:id],
      workspace_id: workspace[:id],
      data: hash_including(task_content: "Book the vet", task_list_name: "Home")
    )
  end

  it "raises when sending fails, so the worker tries again, and leaves nothing behind for that" do
    allow(APP_CONFIG).to receive(:test?).and_return(false)
    allow(Notifications::Dispatch).to receive(:call) do
      TestFactories.notification(workspace: workspace, user: user)
      raise "Connection lost"
    end

    expect { described_class.call(task_alert_id: alert_id, fire_at: scheduled_for) }.to raise_error("Connection lost")

    expect(DB[:notifications].count).to eq(0)
  end

  it "links to the tasks of the reminder's own workspace" do
    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    expect(Notifications::Dispatch).to have_received(:call).with(
      hash_including(data: hash_including(tasks_url: end_with("/tasks?workspace=#{workspace[:id]}")))
    )
  end

  it "queues it again when its moment moved later without a reschedule, as new zone rules can" do
    allow(Jobs::Queue).to receive(:enqueue)
    an_hour_early = (Time.iso8601(scheduled_for) - 3600).iso8601

    described_class.call(task_alert_id: alert_id, fire_at: an_hour_early)

    expect(Notifications::Dispatch).not_to have_received(:call)
    expect(Jobs::Queue).to have_received(:enqueue).with(hash_including(scheduled_at: Time.iso8601(scheduled_for)))
  end

  it "sends nothing once the workspace no longer uses tasks" do
    DB[:workspaces].where(id: workspace[:id]).update(features: Sequel.pg_array(["events"], :text))

    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    expect(Notifications::Dispatch).not_to have_received(:call)
  end

  it "sends nothing when the due date moved since it was queued" do
    allow(Jobs::Queue).to receive(:enqueue)
    DB[:task_items].where(id: item[:id]).update(due: "2099-05-05T09:30:00")

    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    expect(Notifications::Dispatch).not_to have_received(:call)
  end

  it "sends nothing for a task that's done, has lost its due date, or a reminder that's gone" do
    DB[:task_items].where(id: item[:id]).update(completed_at: Time.now)
    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    DB[:task_items].where(id: item[:id]).update(completed_at: nil, due: nil)
    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    DB[:task_alerts].where(id: alert_id).delete
    described_class.call(task_alert_id: alert_id, fire_at: scheduled_for)

    expect(Notifications::Dispatch).not_to have_received(:call)
  end

  it "goes when its person leaves the workspace" do
    DB[:workspace_memberships].where(workspace_id: workspace[:id], user_id: user[:id]).delete

    expect(DB[:task_alerts].where(id: alert_id).count).to eq(0)
  end
end
