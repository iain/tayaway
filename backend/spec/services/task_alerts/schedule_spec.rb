# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskAlerts::Schedule do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
  let(:item) { TestFactories.task_item(task_list: list, user: user) }

  before do
    TestFactories.workspace_membership(workspace: workspace, user: user)
    allow(Jobs::Queue).to receive(:enqueue)
  end

  def give_due(due, show_without_time: false, completed_at: nil)
    DB[:task_items].where(id: item[:id]).update(due: due, show_without_time: show_without_time, completed_at: completed_at)
  end

  def alert(offset)
    id = SecureRandom.uuid
    DB[:task_alerts].insert(
      id: id, user_id: user[:id], workspace_id: workspace[:id], task_item_id: item[:id],
      trigger: Sequel.pg_jsonb({ "@type" => "OffsetTrigger", "offset" => offset, "relativeTo" => "end" })
    )
    TaskAlert.find(id)
  end

  def amsterdam(*wall_clock)
    TZInfo::Timezone.get("Europe/Amsterdam").local_to_utc(Time.utc(*wall_clock))
  end

  describe ".fire_at" do
    def fire_at(due, offset, show_without_time: false)
      described_class.fire_at(
        due: due, show_without_time: show_without_time, offset: SignedDuration.parse(offset), zone: "Europe/Amsterdam"
      )
    end

    it "is the due time moved by the offset, read in the workspace's zone" do
      expect(fire_at("2027-01-15T09:30:00", "-PT15M")).to eq(amsterdam(2027, 1, 15, 9, 15))
    end

    it "keeps a day before at the same wall-clock time across a clock change" do
      # Clocks go forward on 28 March 2027; a day is a calendar day
      expect(fire_at("2027-03-29T09:00:00", "-P1D")).to eq(amsterdam(2027, 3, 28, 9, 0))
    end

    it "counts hours exactly across a clock change" do
      # 03:30 summer time is 01:30 UTC; an hour before is 00:30 UTC, 01:30 winter time
      expect(fire_at("2027-03-28T03:30:00", "-PT1H")).to eq(Time.utc(2027, 3, 28, 0, 30))
    end

    it "takes the first of a time that happens twice, when the clocks go back" do
      # 02:30 on 31 October 2027 comes once in summer time, then again in winter
      expect(fire_at("2027-10-31T02:30:00", "PT0S")).to eq(Time.utc(2027, 10, 31, 0, 30))
      expect(fire_at("2027-10-31T00:00:00", "PT2H30M", show_without_time: true)).to eq(Time.utc(2027, 10, 31, 0, 30))
    end

    it "reads the offset of a due date without a time on the wall clock" do
      # Exactly nine hours after midnight would be 10:00 on the day the clocks go forward
      expect(fire_at("2027-03-28T00:00:00", "PT9H", show_without_time: true)).to eq(amsterdam(2027, 3, 28, 9, 0))
      expect(fire_at("2027-03-29T00:00:00", "-PT15H", show_without_time: true)).to eq(amsterdam(2027, 3, 28, 9, 0))
    end
  end

  describe ".call" do
    it "queues the reminder for the moment it fires" do
      give_due("2099-05-04T09:30:00")
      reminder = alert("-PT15M")

      described_class.call(alert: reminder)

      at = amsterdam(2099, 5, 4, 9, 15)
      expect(Jobs::Queue).to have_received(:enqueue).with(
        job_class: "TaskAlerts::Send::Job",
        args: { task_alert_id: reminder.id.to_s, fire_at: at.iso8601 },
        scheduled_at: at
      )
    end

    it "reads the due date in the workspace's zone" do
      DB[:workspaces].where(id: workspace[:id]).update(timezone: "America/New_York")
      give_due("2099-05-04T09:30:00")

      described_class.call(alert: alert("PT0S"))

      new_york = TZInfo::Timezone.get("America/New_York").local_to_utc(Time.utc(2099, 5, 4, 9, 30))
      expect(Jobs::Queue).to have_received(:enqueue).with(hash_including(scheduled_at: new_york))
    end

    it "queues nothing for a task without a due date, a done task or a moment past" do
      reminder = alert("-PT15M")
      described_class.call(alert: reminder)

      give_due("2099-05-04T09:30:00", completed_at: Time.now)
      described_class.call(alert: reminder)

      give_due("2001-05-04T09:30:00")
      described_class.call(alert: reminder)

      expect(Jobs::Queue).not_to have_received(:enqueue)
    end

    it "drops the reminder's pending job first, so a moved due date doesn't leave it behind" do
      reminder = alert("-PT15M")
      DB[Jobs::Queue::TABLE].insert(
        job_class: "TaskAlerts::Send::Job",
        args: Sequel.pg_jsonb({ task_alert_id: reminder.id.to_s, fire_at: "2099-05-04T07:15:00Z" }),
        scheduled_at: Time.utc(2099, 5, 4, 7, 15)
      )
      give_due("2099-05-05T09:30:00")

      described_class.call(alert: reminder)

      expect(DB[Jobs::Queue::TABLE].where(job_class: "TaskAlerts::Send::Job").count).to eq(0)
      expect(Jobs::Queue).to have_received(:enqueue).once
    end
  end

  describe ".for_task_item" do
    it "reschedules everyone's reminder on the task" do
      partner = TestFactories.user
      TestFactories.workspace_membership(workspace: workspace, user: partner)
      give_due("2099-05-04T09:30:00")
      alert("-PT15M")
      DB[:task_alerts].insert(
        user_id: partner[:id], workspace_id: workspace[:id], task_item_id: item[:id],
        trigger: Sequel.pg_jsonb({ "@type" => "OffsetTrigger", "offset" => "-PT1H", "relativeTo" => "end" })
      )

      described_class.for_task_item(item[:id])

      expect(Jobs::Queue).to have_received(:enqueue).twice
    end
  end
end
