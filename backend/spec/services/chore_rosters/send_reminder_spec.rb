# frozen_string_literal: true

require "spec_helper"

RSpec.describe ChoreRosters::SendReminder do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:event) { TestFactories.event(workspace: workspace, user: user, name: "Cabin trip") }
  let(:roster) { TestFactories.chore_roster(event: event, user: user) }
  let(:chore) { TestFactories.chore(chore_roster: roster, name: "Cooking", time: "18:00") }
  let(:assignment) { TestFactories.chore_assignment(chore: chore, user: user, date: Date.new(2026, 7, 1)) }

  before { TestFactories.workspace_membership(workspace: workspace, user: user) }

  describe ".call" do
    it "delivers a chore_reminder in-app notification to the assigned user" do
      described_class.call(chore_assignment_id: assignment[:id])

      row = DB[:notifications].where(user_id: user[:id]).first
      expect(row).not_to be_nil
      expect(row[:kind]).to eq("chore_reminder")
      expect(row[:workspace_id].to_s).to eq(workspace[:id].to_s)
      expect(row[:data]["body"]).to include("Cooking")
      expect(row[:data]["href"]).to include("/events/#{event[:id]}/chores")
    end

    it "raises when sending fails, so the worker tries again, and leaves nothing behind for that" do
      allow(Notifications::Dispatch).to receive(:call) do
        TestFactories.notification(workspace: workspace, user: user)
        raise "Connection lost"
      end

      APP_CONFIG.with(app_env: "production") do
        expect { described_class.call(chore_assignment_id: assignment[:id]) }.to raise_error("Connection lost")
      end

      expect(DB[:notifications].count).to eq(0)
    end

    it "no-ops when the workspace no longer uses events" do
      DB[:workspaces].where(id: workspace[:id]).update(features: Sequel.pg_array(["tasks"], :text))

      described_class.call(chore_assignment_id: assignment[:id])

      expect(DB[:notifications].count).to eq(0)
    end

    it "no-ops when the assignment no longer exists" do
      described_class.call(chore_assignment_id: SecureRandom.uuid)

      expect(DB[:notifications].count).to eq(0)
    end

    it "no-ops when the assigned user is no longer a workspace member" do
      stranger = TestFactories.user
      a = TestFactories.chore_assignment(chore: chore, user: stranger, date: Date.new(2026, 7, 1))

      described_class.call(chore_assignment_id: a[:id])

      expect(DB[:notifications].where(user_id: stranger[:id]).count).to eq(0)
    end

    it "delivers a guest's reminder to their host, named after the guest" do
      guest = TestFactories.guest(workspace: workspace, name: "Emma")
      guest_attendance = TestFactories.attendance(event: event, guest: guest, host: user)
      a = TestFactories.chore_assignment(chore: chore, attendance: guest_attendance, date: Date.new(2026, 7, 1))

      described_class.call(chore_assignment_id: a[:id])

      row = DB[:notifications].where(user_id: user[:id]).first
      expect(row).not_to be_nil
      expect(row[:kind]).to eq("chore_reminder")
      expect(row[:data]["body"]).to include("Emma")
      expect(row[:data]["body"]).to include("Cooking")
    end

    it "no-ops when a guest's host is no longer a workspace member" do
      outside_host = TestFactories.user
      guest = TestFactories.guest(workspace: workspace, name: "Emma")
      guest_attendance = TestFactories.attendance(event: event, guest: guest, host: outside_host)
      a = TestFactories.chore_assignment(chore: chore, attendance: guest_attendance, date: Date.new(2026, 7, 1))

      described_class.call(chore_assignment_id: a[:id])

      expect(DB[:notifications].count).to eq(0)
    end

    it "no-ops when the chore has no time" do
      timeless = TestFactories.chore(chore_roster: roster, name: "Dishes")
      a = TestFactories.chore_assignment(chore: timeless, user: user, date: Date.new(2026, 7, 1))

      described_class.call(chore_assignment_id: a[:id])

      expect(DB[:notifications].count).to eq(0)
    end

    it "no-ops when the chore time was edited since the job was scheduled" do
      # chore.time is 18:00; this job was scheduled for the old 09:00
      described_class.call(chore_assignment_id: assignment[:id], expected_time: "09:00")

      expect(DB[:notifications].count).to eq(0)
    end

    it "delivers when the expected time still matches" do
      described_class.call(chore_assignment_id: assignment[:id], expected_time: "18:00")

      expect(DB[:notifications].where(user_id: user[:id]).count).to eq(1)
    end

    it "delivers for a legacy job with no expected time" do
      described_class.call(chore_assignment_id: assignment[:id])

      expect(DB[:notifications].where(user_id: user[:id]).count).to eq(1)
    end
  end

  describe "via the scheduled job" do
    it "delivers the reminder when a due job is drained by the worker" do
      DB[Jobs::Queue::TABLE].insert(
        job_class: "ChoreRosters::SendReminder::Job",
        args: Sequel.pg_jsonb({ chore_assignment_id: assignment[:id] }),
        scheduled_at: Time.now - 1
      )

      Jobs::Worker.drain

      row = DB[:notifications].where(user_id: user[:id]).first
      expect(row).not_to be_nil
      expect(row[:kind]).to eq("chore_reminder")
      expect(DB[Jobs::Queue::TABLE].count).to eq(0)
    end
  end
end
