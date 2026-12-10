# frozen_string_literal: true

require "spec_helper"

RSpec.describe DatePolls::Create do
  let(:workspace) { TestFactories.workspace }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  it "returns failure when user is not the event owner" do
    owner = TestFactories.user
    other_user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: owner)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(other_user),
      deadline: (Time.now + 86_400).iso8601
    )

    expect(result.failure?).to be true
    expect(result.failure.reason).to eq("not_owner")
  end

  it "[SYNC-G-506] opens one poll when the owner's two devices open one on the same event at once", :committed do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    owner = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: owner)
    membership = membership_for(owner)
    allow(described_class).to receive(:create_poll).and_wrap_original do |original, *args|
      Thread.current[:writer].pause
      original.call(*args)
    end
    results = {}
    open_poll = lambda do |name|
      lambda do |writer|
        Thread.current[:writer] = writer
        results[name] = described_class.call(event_id: event[:id], membership: membership, deadline: (Time.now + 86_400).iso8601)
      end
    end
    interleaving = SyncInterleaving.new(first: open_poll.call(:first), second: open_poll.call(:second))

    interleaving.advance(:first)
    interleaving.advance(:second)
    interleaving.finish

    expect(DB[:date_polls].where(event_id: event[:id]).count).to eq(1)
    expect(results.transform_values { |result| result.failure&.message })
      .to eq(first: nil, second: "A date poll already exists for this event")
  end

  it "returns failure when a poll already exists" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.date_poll(event: event)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: (Time.now + 86_400).iso8601
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("A date poll already exists for this event")
  end

  it "returns failure when deadline is missing" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Deadline is required")
  end

  it "returns failure when deadline is in the past" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: (Time.now - 86_400).iso8601
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Deadline must be in the future")
  end

  it "creates a date poll and returns success" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    deadline = (Time.now + 86_400).iso8601

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: deadline
    )

    expect(result.success?).to be true
    poll = result.value![:objects].find { |o| o[:objectType] == "datePoll" }
    expect(poll).not_to be_nil
    expect(poll[:eventId]).to eq(event[:id])
    expect(poll[:status]).to eq("open")
    event_obj = result.value![:objects].find { |o| o[:objectType] == "event" }
    expect(event_obj[:datePollId]).to eq(poll[:id])
  end

  describe "event_created notifications" do
    # Recipient/exclusion logic is covered in Events::OnCreated's spec.
    # Here we verify the two wire-up rules specific to opening a poll:
    # an undated event triggers an announce, a dated event doesn't (the
    # announce already fired at create time).

    it "lands a notification row in another member's inbox when the poll opens on an undated event" do
      owner = TestFactories.user
      other = TestFactories.user
      event = TestFactories.event(workspace: workspace, user: owner)
      owner_membership = membership_for(owner)
      membership_for(other)

      described_class.call(
        event_id: event[:id],
        membership: owner_membership,
        deadline: (Time.now + 86_400).iso8601
      )

      rows = DB[:notifications].where(user_id: other[:id], kind: "event_created").all
      expect(rows.length).to eq(1)
    end

    it "stays silent when the event already has dates (announce already fired at create)" do
      owner = TestFactories.user
      other = TestFactories.user
      event = TestFactories.event(workspace: workspace, user: owner)
      DB[:events].where(id: event[:id]).update(start_date: Date.today, end_date: Date.today + 2)
      owner_membership = membership_for(owner)
      membership_for(other)

      described_class.call(
        event_id: event[:id],
        membership: owner_membership,
        deadline: (Time.now + 86_400).iso8601
      )

      expect(DB[:notifications].where(kind: "event_created").count).to eq(0)
    end
  end
end
