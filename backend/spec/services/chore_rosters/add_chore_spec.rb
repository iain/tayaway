# frozen_string_literal: true

require "spec_helper"

RSpec.describe ChoreRosters::AddChore do
  let(:user) { TestFactories.user }
  let(:workspace) { TestFactories.workspace }
  let(:event) do
    e = TestFactories.event(workspace: workspace, user: user)
    DB[:events].where(id: e[:id]).update(start_date: Date.new(2026, 3, 1), end_date: Date.new(2026, 3, 7))
    DB[:events].where(id: e[:id]).first
  end
  let(:roster) { TestFactories.chore_roster(event: event, user: user) }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  it "adds a chore to the roster" do
    result = described_class.call(
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      name: "Cooking",
      people_per_day: 2
    )

    expect(result.success?).to be true
    chore = result.value![:objects].find { |o| o[:objectType] == "chore" }
    expect(chore[:name]).to eq("Cooking")
    expect(chore[:peoplePerDay]).to eq(2)
  end

  it "records the new chore in the audit log when the roster has others and the client sent no id" do
    TestFactories.chore(chore_roster: roster)

    described_class.call(
      roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(user),
      name: "Cooking", people_per_day: 2
    )

    expect(DB[:audit_log_entries].select_map(:subject_id)).to eq([DB[:chores].where(name: "Cooking").get(:id)])
  end

  it "fails with empty name" do
    result = described_class.call(
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      name: "",
      people_per_day: 1
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to include("Name")
  end

  it "stores an optional time of day" do
    result = described_class.call(
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      name: "Cooking",
      people_per_day: 1,
      time: "18:00"
    )

    expect(result.success?).to be true
    chore = result.value![:objects].find { |o| o[:objectType] == "chore" }
    expect(chore[:time]).to eq("18:00")
  end

  it "rejects a malformed time" do
    result = described_class.call(
      roster_id: roster[:id],
      workspace_id: workspace[:id],
      membership: membership_for(user),
      name: "Cooking",
      people_per_day: 1,
      time: "25:99"
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to include("time")
  end

  it "[SYNC-G-203] refuses an id another chore has, and shows nothing of it" do
    theirs = TestFactories.chore(chore_roster: TestFactories.chore_roster, name: "Their secret")

    result = described_class.call(roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(user),
                                  name: "Test", people_per_day: 1, id: theirs[:id]
    )

    expect(result.failure.code).to eq(:conflict)
    expect(DB[:chores].where(id: theirs[:id]).get(:name)).to eq("Their secret")
  end
end
