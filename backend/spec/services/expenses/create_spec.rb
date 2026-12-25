# frozen_string_literal: true

require "spec_helper"

RSpec.describe Expenses::Create do
  let(:user) { TestFactories.user }
  let(:workspace) { TestFactories.workspace }
  let(:membership) do
    row = TestFactories.workspace_membership(workspace: workspace, user: user)
    WorkspaceMembership.find(row[:id])
  end
  let(:event) { TestFactories.event(workspace: workspace, user: user) }

  let(:valid_params) do
    {
      event_id: event[:id],
      membership: membership,
      user_id: user[:id],
      workspace_id: workspace[:id],
      description: "Dinner",
      amount: 42.50,
      start_date: "2026-01-01",
      end_date: "2026-01-01"
    }
  end

  def member(name)
    TestFactories.user(name: name).tap { |user| TestFactories.workspace_membership(workspace: workspace, user: user) }
  end

  describe "when the event changes meanwhile", :committed do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    before { skip "not under mutation testing" if ENV.key?("MUTATION_RUN") }

    # The other change comes first and hasn't committed when the expense starts
    def add_expense_during
      TestFactories.attendance(event: event, user: user)
      DB[:events].where(id: event[:id]).update(start_date: Date.new(2026, 1, 1), end_date: Date.new(2026, 1, 2))
      params = valid_params
      results = {}
      interleaving = SyncInterleaving.new(
        change: lambda do |writer|
          DB.transaction do
            results[:change] = yield
            writer.pause
          end
        end,
        expense: ->(_writer) { results[:expense] = described_class.call(**params) }
      )

      interleaving.advance(:change)
      interleaving.advance(:expense)
      interleaving.finish
      results
    end

    it "[SYNC-G-506] says the event is gone when it is deleted" do
      results = add_expense_during { Events::Delete.call(event_id: event[:id], membership: membership) }

      expect(results[:change].success?).to be true
      expect(results[:expense].failure.message).to eq("Event not found")
    end

    it "[SYNC-G-506] refuses one for someone who declines" do
      results = add_expense_during do
        Attendances::Upsert.call(
          event_id: event[:id], membership: membership, user_id: user[:id], status: "declined",
          attendance_id: nil, guest_id: nil, guest: nil, days: nil, host_user_id: nil
        )
      end

      expect(results[:change].success?).to be true
      expect(results[:expense].failure.message).to eq("User must RSVP as attending before expenses can be added")
      expect(DB[:expenses].count).to eq(0)
    end

    # The other change has the event locked and still has to write to the
    # payer's attendance when the expense starts
    def add_expense_before_attendances
      TestFactories.attendance(event: event, user: user)
      DB[:events].where(id: event[:id]).update(start_date: Date.new(2026, 1, 1), end_date: Date.new(2026, 1, 2))
      params = valid_params
      results = {}
      interleaving = SyncInterleaving.new(
        change: lambda do |writer|
          DB.transaction do
            Event.lock_result(event[:id])
            writer.pause
            results[:change] = yield
          end
        end,
        expense: ->(_writer) { results[:expense] = described_class.call(**params) }
      )

      interleaving.advance(:change)
      interleaving.advance(:expense)
      interleaving.finish
      results
    end

    it "[SYNC-G-506] doesn't deadlock with a guest being added" do
      results = add_expense_before_attendances do
        Attendances::Upsert.call(
          event_id: event[:id], membership: membership, guest: { "name" => "Robin" }, status: "going",
          attendance_id: nil, user_id: nil, guest_id: nil, days: nil, host_user_id: nil
        )
      end

      expect(results.transform_values(&:success?)).to eq(change: true, expense: true)
    end

    it "[SYNC-G-506] refuses one when new dates ask everyone to answer again" do
      results = add_expense_before_attendances do
        Events::Update.call(
          event_id: event[:id], membership: membership, start_date: "2026-01-01", end_date: "2026-01-05"
        )
      end

      expect(results[:change].success?).to be true
      expect(results[:expense].failure.message).to eq("User must RSVP as attending before expenses can be added")
    end
  end

  describe "input validation" do
    it "fails when description is nil" do
      result = described_class.call(**valid_params, description: nil)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Description is required")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when description is empty" do
      result = described_class.call(**valid_params, description: "")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Description is required")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when description exceeds 255 characters" do
      result = described_class.call(**valid_params, description: "a" * 256)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Description is too long (maximum 255 characters)")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when amount is nil" do
      result = described_class.call(**valid_params, amount: nil)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Amount must be greater than zero")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when amount is zero" do
      result = described_class.call(**valid_params, amount: 0.0)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Amount must be greater than zero")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when amount is negative" do
      result = described_class.call(**valid_params, amount: -5.0)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Amount must be greater than zero")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when amount exceeds 1,000,000" do
      result = described_class.call(**valid_params, amount: 1_000_001.0)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Amount cannot exceed 1,000,000")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when start_date is nil" do
      result = described_class.call(**valid_params, start_date: nil)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Start date and end date are required")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when end_date is empty" do
      result = described_class.call(**valid_params, end_date: "")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Start date and end date are required")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when end_date is nil" do
      result = described_class.call(**valid_params, end_date: nil)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Start date and end date are required")
      expect(result.failure.http_status).to eq(400)
    end
  end

  describe "event date range validation" do
    it "fails when expense start_date is before event start_date" do
      DB[:events].where(id: event[:id]).update(
        start_date: Date.parse("2026-01-10"),
        end_date: Date.parse("2026-01-20")
      )
      TestFactories.attendance(event: event, user: user)

      result = described_class.call(**valid_params, start_date: "2026-01-05", end_date: "2026-01-15")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Expense dates must fall within event date range")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when expense end_date is after event end_date" do
      DB[:events].where(id: event[:id]).update(
        start_date: Date.parse("2026-01-10"),
        end_date: Date.parse("2026-01-20")
      )
      TestFactories.attendance(event: event, user: user)

      result = described_class.call(**valid_params, start_date: "2026-01-15", end_date: "2026-01-25")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Expense dates must fall within event date range")
      expect(result.failure.http_status).to eq(400)
    end
  end

  it "fails when user has no RSVP for the event" do
    result = described_class.call(**valid_params)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("User must RSVP as attending before expenses can be added")
    expect(result.failure.http_status).to eq(403)
  end

  it "fails when user has RSVP with attending: false" do
    TestFactories.attendance(event: event, user: user, status: "declined")

    result = described_class.call(**valid_params)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("User must RSVP as attending before expenses can be added")
  end

  it "succeeds when user has RSVP with attending: true" do
    TestFactories.attendance(event: event, user: user)

    result = described_class.call(**valid_params)

    expect(result.success?).to be true
    expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
    expect(expense[:description]).to eq("Dinner")
    expect(expense[:amount]).to eq(42.5)
  end

  describe "date validation" do
    it "fails when start_date is not in YYYY-MM-DD format" do
      result = described_class.call(**valid_params, start_date: "01/01/2026", end_date: "2026-01-01")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Dates must be in YYYY-MM-DD format")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when end_date is not in YYYY-MM-DD format" do
      result = described_class.call(**valid_params, start_date: "2026-01-01", end_date: "January 5, 2026")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Dates must be in YYYY-MM-DD format")
      expect(result.failure.http_status).to eq(400)
    end

    it "fails when start_date is after end_date" do
      result = described_class.call(**valid_params, start_date: "2026-01-05", end_date: "2026-01-01")

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Start date must be on or before end date")
    end
  end

  describe "participant_ids" do
    let(:alice) { member("Alice") }
    let(:bob) { member("Bob") }

    before do
      TestFactories.attendance(event: event, user: user)
    end

    it "creates expense_participants when participant_ids provided" do
      result = described_class.call(**valid_params, participant_ids: [alice[:id], bob[:id]])

      expect(result.success?).to be true
      participants = result.value![:objects].select { |o| o[:objectType] == "expenseParticipant" }
      expect(participants.length).to eq(2)
      expect(participants.map { |p| p[:userId] }).to contain_exactly(alice[:id], bob[:id])

      expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
      expect(expense[:participantIds]).to match_array(participants.map { |p| p[:id] })
    end

    it "creates no participants when participant_ids is nil" do
      result = described_class.call(**valid_params, participant_ids: nil)

      expect(result.success?).to be true
      expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
      expect(expense[:participantIds]).to eq([])
    end

    it "creates no participants when participant_ids is empty" do
      result = described_class.call(**valid_params, participant_ids: [])

      expect(result.success?).to be true
      expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
      expect(expense[:participantIds]).to eq([])
    end

    it "fails when participant_ids contain invalid user IDs" do
      result = described_class.call(**valid_params, participant_ids: [SecureRandom.uuid])

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("One or more participant user IDs are invalid")
    end

    it "refuses a participant from outside the workspace" do
      outsider = TestFactories.user(name: "Outsider")

      result = described_class.call(**valid_params, participants: [{ user_id: outsider[:id] }])

      expect(result.failure.message).to eq("One or more participant user IDs are invalid")
      expect(result.failure.http_status).to eq(400)
    end

    it "refuses participant user ids that aren't UUIDs" do
      result = described_class.call(**valid_params, participants: [{ user_id: "alice" }])

      expect(result.failure.message).to eq("One or more participant user IDs are invalid")
      expect(result.failure.http_status).to eq(400)
    end

    it "accepts participants with explicit factors" do
      result = described_class.call(
        **valid_params,
        participants: [
          { user_id: alice[:id], factor: 2.0 },
          { user_id: bob[:id], factor: 0.5 }
        ]
      )

      expect(result.success?).to be true
      participants = result.value![:objects].select { |o| o[:objectType] == "expenseParticipant" }
      expect(participants.length).to eq(2)
      by_user = participants.to_h { |p| [p[:userId], p] }
      expect(by_user[alice[:id]][:factor]).to eq(2.0)
      expect(by_user[bob[:id]][:factor]).to eq(0.5)
    end

    it "defaults factor to 1 when participants omit it" do
      result = described_class.call(
        **valid_params,
        participants: [{ user_id: alice[:id] }]
      )

      expect(result.success?).to be true
      participant = result.value![:objects].find { |o| o[:objectType] == "expenseParticipant" }
      expect(participant[:factor]).to eq(1.0)
    end

    it "creates participants under the ids the client gave them" do
      alice_row = SecureRandom.uuid
      bob_row = SecureRandom.uuid

      result = described_class.call(
        **valid_params,
        participants: [
          { "id" => alice_row, "user_id" => alice[:id], "factor" => 2.0 },
          { "id" => bob_row, "user_id" => bob[:id], "factor" => 1.0 }
        ]
      )

      expect(result.success?).to be true
      participants = result.value![:objects].select { |o| o[:objectType] == "expenseParticipant" }
      expect(participants.to_h { |p| [p[:id], p[:userId]] }).to eq(alice_row => alice[:id], bob_row => bob[:id])
    end

    it "refuses participant ids that aren't UUIDs" do
      result = described_class.call(**valid_params, participants: [{ id: "one", user_id: alice[:id] }])

      expect(result.failure.message).to eq("Participant id must be a UUID")
      expect(result.failure.http_status).to eq(400)
    end

    it "refuses the same id for two participants" do
      id = SecureRandom.uuid

      result = described_class.call(
        **valid_params,
        participants: [{ id: id, user_id: alice[:id] }, { id: id, user_id: bob[:id] }]
      )

      expect(result.failure.message).to eq("Participant ids must be unique")
      expect(result.failure.http_status).to eq(400)
    end

    it "refuses a participant id that is taken" do
      id = SecureRandom.uuid
      described_class.call(**valid_params, participants: [{ id: id, user_id: alice[:id] }])

      result = described_class.call(**valid_params, participants: [{ id: id, user_id: bob[:id] }])

      expect(result.failure.message).to eq("Something with this id already exists")
      expect(result.failure.http_status).to eq(409)
      expect(DB[:expense_participants].where(id: id).get(:user_id)).to eq(alice[:id])
    end

    it "legacy participant_ids payload defaults factors to 1" do
      result = described_class.call(**valid_params, participant_ids: [alice[:id]])

      expect(result.success?).to be true
      participant = result.value![:objects].find { |o| o[:objectType] == "expenseParticipant" }
      expect(participant[:factor]).to eq(1.0)
    end

    it "rejects a factor below 0.5" do
      result = described_class.call(
        **valid_params,
        participants: [{ user_id: alice[:id], factor: 0.25 }]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Participant factor must be a multiple of 0.5 between 0.5 and 9.5")
    end

    it "rejects a factor above 9.5" do
      result = described_class.call(
        **valid_params,
        participants: [{ user_id: alice[:id], factor: 10.0 }]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Participant factor must be a multiple of 0.5 between 0.5 and 9.5")
    end

    it "rejects a factor that is not a multiple of 0.5" do
      result = described_class.call(
        **valid_params,
        participants: [{ user_id: alice[:id], factor: 1.37 }]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Participant factor must be a multiple of 0.5 between 0.5 and 9.5")
    end

    it "rejects non-hash entries in participants array" do
      result = described_class.call(
        **valid_params,
        participants: [{ user_id: alice[:id], factor: 1.0 }, "bob"]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Each participant must be an object with user_id")
    end

    it "rejects participant entries with blank user_id" do
      result = described_class.call(
        **valid_params,
        participants: [{ user_id: "", factor: 1.0 }]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Each participant must have a user_id")
    end

    it "rejects participant_ids with blank entries" do
      result = described_class.call(**valid_params, participant_ids: [""])

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Each participant must have a user_id")
    end

    it "caps participants at the configured maximum" do
      too_many = Array.new(ValidationLimits::PARTICIPANT_MAX + 1) { { user_id: SecureRandom.uuid, factor: 1.0 } }
      result = described_class.call(**valid_params, participants: too_many)

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Too many participants (maximum #{ValidationLimits::PARTICIPANT_MAX})")
    end

    it "prefers participants over participant_ids when both are given" do
      result = described_class.call(
        **valid_params,
        participant_ids: [bob[:id]],
        participants: [{ user_id: alice[:id], factor: 2.0 }]
      )

      expect(result.success?).to be true
      participants = result.value![:objects].select { |o| o[:objectType] == "expenseParticipant" }
      expect(participants.length).to eq(1)
      expect(participants.first[:userId]).to eq(alice[:id])
      expect(participants.first[:factor]).to eq(2.0)
    end
  end

  describe "acting on behalf of another member" do
    let(:other_user) { TestFactories.user(name: "Bob") }
    let(:other_membership) do
      row = TestFactories.workspace_membership(workspace: workspace, user: other_user)
      WorkspaceMembership.find(row[:id])
    end

    it "lets a workspace member file an expense on behalf of another member" do
      TestFactories.attendance(event: event, user: other_user)
      other_membership # ensure created

      result = described_class.call(**valid_params, user_id: other_user[:id])

      expect(result.success?).to be true
      expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
      expect(expense[:userId]).to eq(other_user[:id])
    end

    it "rejects when the subject is not a workspace member" do
      stranger = TestFactories.user
      TestFactories.attendance(event: event, user: user)

      result = described_class.call(**valid_params, user_id: stranger[:id])

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("User is not a member of this workspace")
    end

    it "checks the subject's RSVP, not the actor's" do
      TestFactories.attendance(event: event, user: user) # actor is attending
      other_membership # subject is a workspace member but has not RSVP'd

      result = described_class.call(**valid_params, user_id: other_user[:id])

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("User must RSVP as attending before expenses can be added")
    end
  end

  it "refuses an id that is taken, without showing the expense that has it" do
    TestFactories.attendance(event: event, user: user)
    id = SecureRandom.uuid
    described_class.call(**valid_params, id: id, description: "Original")

    result = described_class.call(**valid_params, id: id)

    expect(result.failure.message).to eq("Something with this id already exists")
    expect(result.failure.http_status).to eq(409)
    expect(DB[:expenses].where(id: id).select_map(:description)).to eq(["Original"])
  end
end
