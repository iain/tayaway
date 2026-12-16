# frozen_string_literal: true

require "spec_helper"

RSpec.describe ChoreRosters::ClearUnpinned do
  # Pin the fence to the machine's date so the Date.today-based fixtures below
  # can't drift across the event zone's midnight.
  before { allow(Timezones).to receive(:today).and_return(Date.today) }

  def membership_for(workspace, usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  it "returns failure when roster not found" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    result = described_class.call(roster_id: SecureRandom.uuid, workspace_id: workspace[:id], membership: membership_for(workspace, user))

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Chore roster not found")
  end

  it "deletes non-pinned assignments while preserving pinned ones" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    roster = TestFactories.chore_roster(event: event, user: user)
    chore = TestFactories.chore(chore_roster: roster)

    pinned = TestFactories.chore_assignment(chore: chore, user: user, date: Date.today, pinned: true)
    unpinned1 = TestFactories.chore_assignment(chore: chore, user: user, date: Date.today + 1, pinned: false)
    unpinned2 = TestFactories.chore_assignment(chore: chore, user: user, date: Date.today + 2, pinned: false)

    result = described_class.call(roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(workspace, user))

    expect(result.success?).to be true
    expect(result.value![:deleted].map { |d| d[:id] }).to contain_exactly(unpinned1[:id], unpinned2[:id])
    expect(DB[:chore_assignments].where(id: pinned[:id]).count).to eq(1)
    expect(DB[:chore_assignments].where(id: unpinned1[:id]).count).to eq(0)
    expect(DB[:chore_assignments].where(id: unpinned2[:id]).count).to eq(0)
  end

  it "clears only assignments from today onward, keeping the past-day record" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    roster = TestFactories.chore_roster(event: event, user: user)
    chore = TestFactories.chore(chore_roster: roster)

    past = TestFactories.chore_assignment(chore: chore, user: user, date: Date.today - 1, pinned: false)
    today_row = TestFactories.chore_assignment(chore: chore, user: user, date: Date.today, pinned: false)
    future = TestFactories.chore_assignment(chore: chore, user: user, date: Date.today + 1, pinned: false)

    result = described_class.call(roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(workspace, user))

    expect(result.success?).to be true
    expect(result.value![:deleted].map { |d| d[:id] }).to contain_exactly(today_row[:id], future[:id])
    expect(DB[:chore_assignments].where(id: past[:id]).count).to eq(1)
  end

  it "keeps today's row for a timed chore that has already started" do
    allow(Timezones).to receive_messages(now: Time.new(2026, 3, 3, 16, 0, 0), today: Date.new(2026, 3, 3))
    workspace = TestFactories.workspace
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    roster = TestFactories.chore_roster(event: event, user: user)
    morning = TestFactories.chore(chore_roster: roster, time: "10:00")
    evening = TestFactories.chore(chore_roster: roster, time: "17:00")

    done = TestFactories.chore_assignment(chore: morning, user: user, date: Date.new(2026, 3, 3), pinned: false)
    ahead = TestFactories.chore_assignment(chore: evening, user: user, date: Date.new(2026, 3, 3), pinned: false)
    tomorrow = TestFactories.chore_assignment(chore: morning, user: user, date: Date.new(2026, 3, 4), pinned: false)

    result = described_class.call(roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(workspace, user))

    expect(result.success?).to be true
    expect(result.value![:deleted].map { |d| d[:id] }).to contain_exactly(ahead[:id], tomorrow[:id])
    expect(DB[:chore_assignments].where(id: done[:id]).count).to eq(1)
  end

  it "does nothing when no non-pinned assignments exist" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    roster = TestFactories.chore_roster(event: event, user: user)
    chore = TestFactories.chore(chore_roster: roster)

    TestFactories.chore_assignment(chore: chore, user: user, date: Date.today, pinned: true)

    allow(Broadcaster).to receive(:object_changed)

    result = described_class.call(roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(workspace, user))

    expect(result.success?).to be true
    expect(result.value![:deleted]).to eq([])
    expect(DB[:chore_assignments].count).to eq(1)
    expect(Broadcaster).not_to have_received(:object_changed)
  end

  it "does not broadcast when roster has no assignments at all" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    roster = TestFactories.chore_roster(event: event, user: user)

    allow(Broadcaster).to receive(:object_changed)

    result = described_class.call(roster_id: roster[:id], workspace_id: workspace[:id], membership: membership_for(workspace, user))

    expect(result.success?).to be true
    expect(result.value![:deleted]).to eq([])
    expect(Broadcaster).not_to have_received(:object_changed)
  end
end
