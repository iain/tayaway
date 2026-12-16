# frozen_string_literal: true

require "spec_helper"

RSpec.describe ChoreRosters::Create do
  let(:user) { TestFactories.user }
  let(:workspace) { TestFactories.workspace }
  let(:membership) do
    row = TestFactories.workspace_membership(workspace: workspace, user: user)
    WorkspaceMembership.find(row[:id])
  end
  let(:event) do
    e = TestFactories.event(workspace: workspace, user: user)
    DB[:events].where(id: e[:id]).update(start_date: Date.new(2026, 3, 1), end_date: Date.new(2026, 3, 7))
    DB[:events].where(id: e[:id]).first
  end

  let(:params) do
    { event_id: event[:id], membership: membership, workspace_id: workspace[:id] }
  end

  it "creates a chore roster" do
    result = described_class.call(**params)

    expect(result.success?).to be true
    roster = result.value![:objects].find { |o| o[:objectType] == "choreRoster" }
    expect(roster[:eventId]).to eq(event[:id].to_s)
  end

  it "fails when event has no dates" do
    no_dates_event = TestFactories.event(workspace: workspace, user: user)

    result = described_class.call(
      event_id: no_dates_event[:id],
      membership: membership,
      workspace_id: workspace[:id]
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to include("dates")
  end

  it "fails when a roster already exists" do
    described_class.call(**params)
    result = described_class.call(**params)

    expect(result.failure?).to be true
    expect(result.failure.message).to include("already exists")
  end

  it "[SYNC-G-203] refuses an id another roster has, rather than giving the new one another id" do
    theirs = TestFactories.chore_roster(event: TestFactories.event(workspace: TestFactories.workspace))

    result = described_class.call(**params, id: theirs[:id])

    expect(result.failure.code).to eq(:conflict)
    expect(DB[:chore_rosters].where(event_id: event[:id]).count).to eq(0)
  end
end
