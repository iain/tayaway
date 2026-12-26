# frozen_string_literal: true

require "spec_helper"

RSpec.describe ChoreRosters::UpdateAssignment do
  let(:user) { TestFactories.user }
  let(:other_user) { TestFactories.user(name: "Other") }
  let(:workspace) { TestFactories.workspace }
  let(:event) do
    e = TestFactories.event(workspace: workspace, user: user)
    DB[:events].where(id: e[:id]).update(start_date: Date.new(2026, 3, 1), end_date: Date.new(2026, 3, 7))
    DB[:events].where(id: e[:id]).first
  end
  let(:roster) { TestFactories.chore_roster(event: event, user: user) }
  let(:chore) { TestFactories.chore(chore_roster: roster, name: "Cooking") }
  let(:assignment) { TestFactories.chore_assignment(chore: chore, user: user, date: Date.new(2026, 3, 1), pinned: true) }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  it "updates the note" do
    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      note: "Pizza night"
    )

    expect(result.success?).to be true
    updated = result.value![:objects].find { |o| o[:objectType] == "choreAssignment" }
    expect(updated[:note]).to eq("Pizza night")
  end

  it "reassigns to a different user, keeping both columns in step" do
    membership_for(other_user)
    attendance = TestFactories.attendance(event: event, user: other_user)

    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      user_id: other_user[:id].to_s
    )

    expect(result.success?).to be true
    updated = result.value![:objects].find { |o| o[:objectType] == "choreAssignment" }
    expect(updated[:userId]).to eq(other_user[:id].to_s)
    expect(updated[:attendanceId]).to eq(attendance[:id].to_s)
  end

  it "refuses to reassign to someone who has the chore that day already, but not to who has this one" do
    membership_for(other_user)
    TestFactories.attendance(event: event, user: other_user)
    TestFactories.chore_assignment(chore: chore, user: other_user, date: Date.new(2026, 3, 1))
    membership = membership_for(user)
    reassign = lambda do |holder|
      described_class.call(
        assignment_id: assignment[:id], roster_id: roster[:id], workspace_id: workspace[:id],
        membership: membership, user_id: holder[:id].to_s
      )
    end

    expect(reassign.call(other_user).failure)
      .to have_attributes(code: :conflict, message: "Other already has this chore that day")
    expect(reassign.call(user).success?).to be true
  end

  it "reassigns via attendance_id, mirroring the member's user_id" do
    membership_for(other_user)
    attendance = TestFactories.attendance(event: event, user: other_user)

    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      attendance_id: attendance[:id].to_s
    )

    expect(result.success?).to be true
    updated = result.value![:objects].find { |o| o[:objectType] == "choreAssignment" }
    expect(updated[:attendanceId]).to eq(attendance[:id].to_s)
    expect(updated[:userId]).to eq(other_user[:id].to_s)
  end

  it "reassigns to a guest attendance, clearing the mirrored userId" do
    guest = TestFactories.guest(workspace: workspace)
    attendance = TestFactories.attendance(event: event, guest: guest, host: user)

    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      attendance_id: attendance[:id].to_s
    )

    expect(result.success?).to be true
    updated = result.value![:objects].find { |o| o[:objectType] == "choreAssignment" }
    expect(updated[:attendanceId]).to eq(attendance[:id].to_s)
    expect(updated[:userId]).to be_nil
  end

  it "reassigns to a guest at the event by guest_id" do
    guest = TestFactories.guest(workspace: workspace, name: "Emma")
    attendance = TestFactories.attendance(event: event, guest: guest, host: user)

    result = described_class.call(
      assignment_id: assignment[:id], roster_id: roster[:id], workspace_id: workspace[:id],
      membership: membership_for(user), guest_id: guest[:id].to_s
    )

    expect(result.success?).to be true
    expect(DB[:chore_assignments].where(id: assignment[:id]).get(%i[attendance_id user_id])).to eq([attendance[:id], nil])
  end

  it "rejects reassigning to an attendance from another event" do
    other_event = TestFactories.event(workspace: workspace, user: user)
    attendance = TestFactories.attendance(event: other_event, user: user)

    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      attendance_id: attendance[:id].to_s
    )

    expect(result.failure.message).to eq("Attendance not found on this event")
  end

  it "rejects reassigning to a non-member (user_id path)" do
    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      user_id: other_user[:id].to_s
    )

    expect(result.failure.message).to eq("User is not a member of this workspace")
  end

  it "returns the parent chore in response" do
    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      note: "Updated"
    )

    chore_obj = result.value![:objects].find { |o| o[:objectType] == "chore" }
    expect(chore_obj).not_to be_nil
  end

  it "clears an existing note when an empty string is given" do
    DB[:chore_assignments].where(id: assignment[:id]).update(note: "Old note")

    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      note: ""
    )

    expect(result.success?).to be true
    updated = result.value![:objects].find { |o| o[:objectType] == "choreAssignment" }
    expect(updated[:note]).to be_nil
  end

  it "fails when the note is too long" do
    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      note: "a" * 501
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Note is too long (maximum 500 characters)")
    expect(result.failure.http_status).to eq(400)
  end

  it "fails when no changes provided" do
    result = described_class.call(
      assignment_id: assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user)
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to include("No changes")
  end

  it "fails for nonexistent assignment" do
    result = described_class.call(
      assignment_id: SecureRandom.uuid,
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      note: "test"
    )

    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(404)
  end

  it "fails when assignment belongs to a different roster" do
    other_event = TestFactories.event(workspace: workspace, user: user)
    other_roster = TestFactories.chore_roster(event: other_event, user: user)
    other_chore = TestFactories.chore(chore_roster: other_roster, name: "Cleaning")
    other_assignment = TestFactories.chore_assignment(chore: other_chore, user: user, date: Date.new(2026, 3, 2), pinned: true)

    result = described_class.call(
      assignment_id: other_assignment[:id],
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      note: "Hacked"
    )

    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(404)
    expect(DB[:chore_assignments].where(id: other_assignment[:id]).first[:note]).to be_nil
  end
end
