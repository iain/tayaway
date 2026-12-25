# frozen_string_literal: true

require "spec_helper"

RSpec.describe DatePolls::Reopen do
  let(:workspace) { TestFactories.workspace }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  it "[SYNC-G-506] also clears an answer that is given at the same moment", :committed do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    DB[:events].where(id: event[:id]).update(start_date: Date.new(2026, 8, 1), end_date: Date.new(2026, 8, 2))
    TestFactories.date_poll(event: event, closed_at: Time.now)
    shared = { event_id: event[:id], membership: membership_for(user) }
    allow(Attendances::Upsert).to receive(:upsert_attendance).and_wrap_original do |original, *args|
      original.call(*args).tap { Thread.current[:writer].pause }
    end
    results = {}
    interleaving = SyncInterleaving.new(
      answer: lambda do |writer|
        Thread.current[:writer] = writer
        unused = { attendance_id: nil, guest_id: nil, guest: nil, days: nil, host_user_id: nil }
        results[:answer] = Attendances::Upsert.call(**shared, **unused, user_id: user[:id], status: "going")
      end,
      reopen: lambda do |_writer|
        results[:reopen] = described_class.call(**shared, deadline: (Time.now + 86_400).iso8601)
      end
    )

    interleaving.advance(:answer)
    interleaving.advance(:reopen)
    interleaving.finish

    expect(results.transform_values(&:success?)).to eq(answer: true, reopen: true)
    expect(DB[:attendances].where(event_id: event[:id]).select_map(:status)).to eq(["pending"])
  end

  it "[SYNC-G-506] doesn't deadlock with an answer whose request has it locked", :committed do
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    DB[:events].where(id: event[:id]).update(start_date: Date.new(2026, 8, 1), end_date: Date.new(2026, 8, 2))
    TestFactories.date_poll(event: event, closed_at: Time.now)
    attendance = TestFactories.attendance(event: event, user: user)
    shared = { event_id: event[:id], membership: membership_for(user) }
    unused = { attendance_id: nil, guest_id: nil, guest: nil, days: nil, host_user_id: nil }
    results = {}
    interleaving = SyncInterleaving.new(
      answer: lambda do |writer|
        DB.transaction do
          # As SyncOverwrites does for the answer its user saw
          DB[:attendances].where(id: attendance[:id]).for_update.first
          writer.pause
          results[:answer] = Attendances::Upsert.call(**shared, **unused, user_id: user[:id], status: "going")
        end
      end,
      reopen: lambda do |_writer|
        results[:reopen] = described_class.call(**shared, deadline: (Time.now + 86_400).iso8601)
      end
    )

    interleaving.advance(:answer)
    interleaving.advance(:reopen)
    interleaving.finish

    expect(results.transform_values(&:success?)).to eq(answer: true, reopen: true)
    expect(DB[:attendances].where(event_id: event[:id]).select_map(:status)).to eq(["pending"])
  end

  it "returns failure when user is not the event owner" do
    owner = TestFactories.user
    other_user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: owner)
    TestFactories.date_poll(event: event, closed_at: Time.now)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(other_user),
      deadline: (Time.now + 86_400).iso8601
    )

    expect(result.failure?).to be true
    expect(result.failure.reason).to eq("not_event_owner")
  end

  it "returns failure when poll is not resolved" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.date_poll(event: event)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: (Time.now + 86_400).iso8601
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Poll is not resolved")
  end

  it "returns failure when deadline is missing" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.date_poll(event: event, closed_at: Time.now)

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Deadline is required")
  end

  it "reopens the poll with a new deadline" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    date_poll = TestFactories.date_poll(event: event, closed_at: Time.now)
    date_range = TestFactories.date_range(date_poll: date_poll)
    DB[:date_polls].where(id: date_poll[:id]).update(selected_date_range_id: date_range[:id])
    new_deadline = (Time.now + 86_400).iso8601

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: new_deadline
    )

    expect(result.success?).to be true
    poll = result.value![:objects].find { |o| o[:objectType] == "datePoll" }
    expect(poll[:status]).to eq("open")
    expect(poll[:selectedDateRangeId]).to be_nil

    db_poll = DB[:date_polls].where(id: date_poll[:id]).first
    expect(db_poll[:closed_at]).to be_nil
    expect(db_poll[:selected_date_range_id]).to be_nil
  end

  it "logs info when poll is reopened" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.date_poll(event: event, closed_at: Time.now)
    logged_messages = []
    allow(APP_LOGGER).to receive(:info) do |&block|
      logged_messages << block.call if block
    end

    described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: (Time.now + 86_400).iso8601
    )

    expect(logged_messages).to include(a_string_including("[DatePolls::Reopen]"))
  end

  it "reverts the event's attendances to pending" do
    user = TestFactories.user
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.date_poll(event: event, closed_at: Time.now)
    DB[:events].where(id: event[:id]).update(start_date: Date.today, end_date: Date.today + 3)
    TestFactories.attendance(event: event, user: user, days: [Date.today])
    member_row = DB[:attendances].where(event_id: event[:id], user_id: user[:id]).first
    guest = TestFactories.guest(workspace: workspace)
    guest_row = TestFactories.attendance(event: event, guest: guest, host: user, status: "going")

    result = described_class.call(
      event_id: event[:id],
      membership: membership_for(user),
      deadline: (Time.now + 86_400).iso8601
    )

    expect(result.success?).to be true
    [member_row, guest_row].each do |row|
      reverted = DB[:attendances].where(id: row[:id]).first
      expect(reverted[:status]).to eq("pending")
      expect(reverted[:days]).to be_nil
    end
  end
end
