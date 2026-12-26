# frozen_string_literal: true

require "spec_helper"

RSpec.describe Expenses::Update do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:other_user) { TestFactories.user }
  let(:event) { TestFactories.event(workspace: workspace, user: user) }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  def member(name)
    TestFactories.user(name: name).tap { |user| TestFactories.workspace_membership(workspace: workspace, user: user) }
  end

  # -- test helper used across examples
  def create_expense(user_row: user, settlement_id: nil)
    id = SecureRandom.uuid
    now = Time.now
    DB[:expenses].insert(
      id: id,
      event_id: event[:id],
      user_id: user_row[:id],
      settlement_id: settlement_id,
      description: "Original",
      amount: 10.0,
      start_date: Date.new(2026, 1, 1),
      end_date: Date.new(2026, 1, 1),
      created_at: now,
      updated_at: now
    )
    id
  end
  it "returns 404 when expense not found" do
    result = described_class.call(
      expense_id: SecureRandom.uuid,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: "New",
      amount: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(404)
  end

  it "returns failure when expense is part of a settlement" do
    settlement_id = SecureRandom.uuid
    now = Time.now
    DB[:settlements].insert(
      id: settlement_id,
      event_id: event[:id],
      user_id: user[:id],
      created_at: now,
      updated_at: now
    )
    expense_id = create_expense(settlement_id: settlement_id)

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: "New",
      amount: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.reason).to eq("settled")
  end

  it "lets another workspace member update an expense on the owner's behalf" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(other_user),
      workspace_id: workspace[:id],
      description: "New",
      amount: nil
    )

    expect(result.success?).to be true
    obj = result.value![:objects].find { |o| o[:objectType] == "expense" }
    expect(obj[:description]).to eq("New")
  end

  it "returns failure when no fields provided" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Description, amount, or dates are required")
  end

  it "returns failure when description is too long" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: "a" * 256,
      amount: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Description is too long (maximum 255 characters)")
  end

  it "returns failure when amount is zero or negative" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: 0.0
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Amount must be greater than zero")
  end

  it "returns failure when amount exceeds maximum" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: 1_000_001.0
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Amount cannot exceed 1,000,000")
  end

  it "returns failure when only start_date is provided" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: nil,
      start_date: "2026-01-01",
      end_date: nil
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Both start date and end date are required")
  end

  it "returns failure when start_date is after end_date" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: nil,
      start_date: "2026-01-05",
      end_date: "2026-01-01"
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Start date must be on or before end date")
  end

  it "returns failure when start_date is not in YYYY-MM-DD format" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: nil,
      start_date: "01/05/2026",
      end_date: "2026-01-05"
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Dates must be in YYYY-MM-DD format")
    expect(result.failure.http_status).to eq(400)
  end

  it "returns failure when end_date is not in YYYY-MM-DD format" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: nil,
      start_date: "2026-01-01",
      end_date: "January 5, 2026"
    )

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Dates must be in YYYY-MM-DD format")
    expect(result.failure.http_status).to eq(400)
  end

  it "updates the description" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: "Updated",
      amount: nil
    )

    expect(result.success?).to be true
    obj = result.value![:objects].find { |o| o[:objectType] == "expense" }
    expect(obj[:description]).to eq("Updated")
  end

  it "updates the amount" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id],
      description: nil,
      amount: 99.99
    )

    expect(result.success?).to be true
    obj = result.value![:objects].find { |o| o[:objectType] == "expense" }
    expect(obj[:amount]).to eq(99.99)
  end

  describe "participant_ids" do
    let(:alice) { member("Alice") }
    let(:bob) { member("Bob") }
    let(:carol) { member("Carol") }

    it "adds participants" do
      expense_id = create_expense

      result = described_class.call(
        expense_id: expense_id,
        membership: membership_for(user),
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participant_ids: [alice[:id], bob[:id]]
      )

      expect(result.success?).to be true
      participants = result.value![:objects].select { |o| o[:objectType] == "expenseParticipant" }
      expect(participants.map { |p| p[:userId] }).to contain_exactly(alice[:id], bob[:id])

      expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
      expect(expense[:participantIds]).to match_array(participants.map { |p| p[:id] })
    end

    it "syncs participants: adds new and removes old" do
      expense_id = create_expense
      # Add initial participants
      now = Time.now
      DB[:expense_participants].insert(id: SecureRandom.uuid, expense_id: expense_id, user_id: alice[:id], created_at: now)
      DB[:expense_participants].insert(id: SecureRandom.uuid, expense_id: expense_id, user_id: bob[:id], created_at: now)

      # Update: remove Alice, keep Bob, add Carol
      result = described_class.call(
        expense_id: expense_id,
        membership: membership_for(user),
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participant_ids: [bob[:id], carol[:id]]
      )

      expect(result.success?).to be true
      participants = result.value![:objects].select { |o| o[:objectType] == "expenseParticipant" }
      expect(participants.map { |p| p[:userId] }).to contain_exactly(bob[:id], carol[:id])
    end

    it "clears all participants when empty array provided" do
      expense_id = create_expense
      now = Time.now
      DB[:expense_participants].insert(id: SecureRandom.uuid, expense_id: expense_id, user_id: alice[:id], created_at: now)

      result = described_class.call(
        expense_id: expense_id,
        membership: membership_for(user),
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participant_ids: []
      )

      expect(result.success?).to be true
      expense = result.value![:objects].find { |o| o[:objectType] == "expense" }
      expect(expense[:participantIds]).to eq([])
    end

    it "rejects participant changes on settled expense" do
      settlement_id = SecureRandom.uuid
      now = Time.now
      DB[:settlements].insert(
        id: settlement_id,
        event_id: event[:id],
        user_id: user[:id],
        created_at: now,
        updated_at: now
      )
      expense_id = create_expense(settlement_id: settlement_id)

      result = described_class.call(
        expense_id: expense_id,
        membership: membership_for(user),
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participant_ids: [alice[:id]]
      )

      expect(result.failure?).to be true
      expect(result.failure.reason).to eq("settled")
    end
  end

  describe "participants with factors" do
    let(:alice) { member("Alice") }
    let(:bob) { member("Bob") }
    let(:user_membership) { membership_for(user) }

    let(:expense_id) do
      TestFactories.attendance(event: event, user: user)
      created = Expenses::Create.call(
        event_id: event[:id],
        membership: user_membership,
        user_id: user[:id],
        workspace_id: workspace[:id],
        description: "Seed",
        amount: 10.0,
        start_date: "2026-07-01",
        end_date: "2026-07-01",
        participants: [
          { user_id: alice[:id], factor: 1.0 },
          { user_id: bob[:id], factor: 1.0 }
        ]
      )
      created.value![:objects].find { |o| o[:objectType] == "expense" }[:id]
    end

    def update_participants(participants, seen: nil)
      described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participants: participants,
        seen_participants: seen
      )
    end

    # User id => factor
    def factors
      ExpenseParticipant.for_expense(expense_id).to_h { |p| [p.user_id.to_s, p.factor] }
    end

    # Row id => [user id, factor]
    def participants_by_row
      ExpenseParticipant.for_expense(expense_id).to_h { |p| [p.id.to_s, [p.user_id.to_s, p.factor]] }
    end

    it "updates factors without deleting and re-adding rows" do
      before_ids = ExpenseParticipant.for_expense(expense_id).map { |p| p.id.to_s }

      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participants: [
          { user_id: alice[:id], factor: 2.0 },
          { user_id: bob[:id], factor: 0.5 }
        ]
      )

      expect(result.success?).to be true
      after = ExpenseParticipant.for_expense(expense_id)
      expect(after.map { |p| p.id.to_s }).to match_array(before_ids)
      by_user = after.to_h { |p| [p.user_id.to_s, p] }
      expect(by_user[alice[:id]].factor).to eq(2.0)
      expect(by_user[bob[:id]].factor).to eq(0.5)
    end

    it "legacy participant_ids payload preserves existing factors" do
      # Seed alice's participant row with a non-default factor
      DB[:expense_participants].where(expense_id: expense_id, user_id: alice[:id]).update(factor: 2.0)

      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participant_ids: [alice[:id]]
      )

      expect(result.success?).to be true
      after = ExpenseParticipant.for_expense(expense_id)
      expect(after.length).to eq(1)
      expect(after.first.user_id.to_s).to eq(alice[:id])
      expect(after.first.factor).to eq(2.0)
    end

    it "legacy participant_ids payload defaults factor to 1.0 for new participants" do
      new_user = member("Carol")

      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participant_ids: [alice[:id], new_user[:id]]
      )

      expect(result.success?).to be true
      after = ExpenseParticipant.for_expense(expense_id)
      by_user = after.to_h { |p| [p.user_id.to_s, p] }
      expect(by_user[new_user[:id]].factor).to eq(1.0)
    end

    it "refuses a new participant from outside the workspace" do
      outsider = TestFactories.user(name: "Outsider")

      result = update_participants([{ user_id: alice[:id] }, { user_id: outsider[:id] }])

      expect(result.failure.message).to eq("One or more participant user IDs are invalid")
      expect(result.failure.http_status).to eq(400)
    end

    it "keeps a participant who has left the workspace since" do
      expense_id
      DB[:workspace_memberships].where(user_id: alice[:id]).delete

      result = update_participants([{ user_id: alice[:id], factor: 2.0 }])

      expect(result.success?).to be true
      expect(participants_by_row.values).to eq([[alice[:id], 2.0]])
    end

    it "refuses participant user ids that aren't UUIDs" do
      result = update_participants([{ user_id: "alice" }])

      expect(result.failure.message).to eq("One or more participant user IDs are invalid")
      expect(result.failure.http_status).to eq(400)
    end

    it "adds participants under the ids the client gave them" do
      carol = member("Carol")
      id = SecureRandom.uuid

      update_participants([{ user_id: alice[:id] }, { "id" => id, "user_id" => carol[:id], "factor" => 2.0 }])

      expect(participants_by_row[id]).to eq([carol[:id], 2.0])
    end

    it "keeps the rows of participants sent with the ids they have" do
      before = participants_by_row

      result = update_participants(before.map { |id, (user_id, _factor)| { id: id, user_id: user_id } })

      expect(result.success?).to be true
      expect(participants_by_row).to eq(before)
    end

    it "takes the client's id for someone added meanwhile, as that is the row it shows" do
      id = SecureRandom.uuid

      update_participants([{ id: id, user_id: alice[:id], factor: 2.0 }])

      expect(participants_by_row).to eq(id => [alice[:id], 2.0])
    end

    it "refuses a participant id that is taken by someone else's row" do
      alice_row = participants_by_row.key([alice[:id], 1.0])

      result = update_participants([{ id: alice_row, user_id: bob[:id] }])

      expect(result.failure.message).to eq("Something with this id already exists")
      expect(result.failure.http_status).to eq(409)
    end

    describe "from someone who saw other participants than there are now" do
      let(:carol) { member("Carol") }

      def alice_and_bob
        [{ user_id: alice[:id], factor: 1.0 }, { user_id: bob[:id], factor: 1.0 }]
      end

      it "[SYNC-G-503] keeps who was added meanwhile" do
        dave = member("Dave")
        update_participants([*alice_and_bob, { user_id: carol[:id] }])

        update_participants([*alice_and_bob, { user_id: dave[:id] }], seen: alice_and_bob)

        expect(factors.keys).to contain_exactly(alice[:id], bob[:id], carol[:id], dave[:id])
      end

      it "keeps the row of who both added under the id it was given last" do
        id = SecureRandom.uuid
        update_participants([*alice_and_bob, { user_id: carol[:id] }])

        update_participants([*alice_and_bob, { id: id, user_id: carol[:id], factor: 2.0 }], seen: alice_and_bob)

        expect(participants_by_row[id]).to eq([carol[:id], 2.0])
        expect(factors.length).to eq(3)
      end

      it "leaves out who was removed meanwhile, also under the id they had" do
        dave = member("Dave")
        with_ids = participants_by_row.map { |id, (user_id, factor)| { id: id, user_id: user_id, factor: factor } }
        update_participants([{ user_id: alice[:id] }])

        result = update_participants([*with_ids, { user_id: dave[:id] }], seen: with_ids)

        expect(result.success?).to be true
        expect(factors.keys).to contain_exactly(alice[:id], dave[:id])
      end

      it "keeps a factor someone else changed, and changes the one the user did" do
        update_participants([{ user_id: alice[:id], factor: 3.0 }, { user_id: bob[:id] }])

        update_participants([{ user_id: alice[:id] }, { user_id: bob[:id], factor: 2.0 }], seen: alice_and_bob)

        expect(factors).to eq(alice[:id] => 3.0, bob[:id] => 2.0)
      end

      it "removes who the user removed, and no one else" do
        update_participants([*alice_and_bob, { user_id: carol[:id] }])

        update_participants([{ user_id: alice[:id] }], seen: alice_and_bob)

        expect(factors.keys).to contain_exactly(alice[:id], carol[:id])
      end

      it "takes the user's whole list when everyone shares by now" do
        dave = member("Dave")
        update_participants([])

        update_participants([*alice_and_bob, { user_id: dave[:id] }], seen: alice_and_bob)

        expect(factors.keys).to contain_exactly(alice[:id], bob[:id], dave[:id])
      end

      it "lets everyone share when the user chose that" do
        update_participants([*alice_and_bob, { user_id: carol[:id] }])

        update_participants([], seen: alice_and_bob)

        expect(factors).to be_empty
      end

      it "takes the user's whole list when no one would be left, as that means everyone" do
        update_participants([{ user_id: alice[:id] }])

        update_participants([{ user_id: bob[:id] }], seen: alice_and_bob)

        expect(factors.keys).to eq([bob[:id]])
      end

      it "leaves out who was removed meanwhile when the user only changed their factor" do
        update_participants([{ user_id: alice[:id] }])

        update_participants([{ user_id: alice[:id] }, { user_id: bob[:id], factor: 2.0 }], seen: alice_and_bob)

        expect(factors).to eq(alice[:id] => 1.0)
      end

      it "refuses more participants than allowed, also when each user added only one" do
        stub_const("ValidationLimits::PARTICIPANT_MAX", 3)
        update_participants([*alice_and_bob, { user_id: carol[:id] }])

        result = update_participants([*alice_and_bob, { user_id: member("Dave")[:id] }], seen: alice_and_bob)

        expect(result.failure.message).to eq("Too many participants (maximum 3)")
        expect(factors.length).to eq(3)
      end

      it "refuses participants it can't read" do
        result = update_participants(alice_and_bob, seen: ["alice"])

        expect(result.failure.message).to eq("Each participant must be an object with user_id")
      end
    end

    it "[SYNC-G-503] waits for another change to the same expense, then adds to it", :committed do
      seen = participants_by_row.values.map { |user_id, factor| { user_id: user_id, factor: factor } }
      carol = member("Carol")
      dave = member("Dave")
      add = ->(user) { update_participants([*seen, { user_id: user[:id] }], seen: seen) }
      race = SyncInterleaving.new(
        carol: lambda { |writer|
          DB.transaction do
            add.call(carol)
            writer.pause
          end
        },
        dave: ->(_writer) { add.call(dave) }
      )

      race.advance(:carol)
      race.advance(:dave)
      race.finish

      expect(factors.keys).to include(carol[:id], dave[:id])
    end

    it "stamps a changed factor with when it changed, not when the request began" do
      expense_id

      update_participants([{ user_id: alice[:id], factor: 2.0 }])

      changed_at = ExpenseParticipant.for_expense(expense_id).first.updated_at
      expect(changed_at).to be > DB.get(Sequel::CURRENT_TIMESTAMP)
    end

    it "refuses factors that aren't numbers" do
      [true, [1], {}, "many"].each do |factor|
        result = update_participants([{ user_id: alice[:id], factor: factor }])

        expect(result.failure.message).to eq("Participant factor must be a multiple of 0.5 between 0.5 and 9.5")
      end
    end

    it "rejects an invalid factor" do
      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participants: [{ user_id: alice[:id], factor: 1.37 }]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Participant factor must be a multiple of 0.5 between 0.5 and 9.5")
    end

    it "rejects non-hash entries in participants array" do
      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participants: [{ user_id: alice[:id], factor: 1.0 }, nil]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Each participant must be an object with user_id")
    end

    it "rejects participant entries with blank user_id" do
      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participants: [{ user_id: "", factor: 1.0 }]
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Each participant must have a user_id")
    end

    it "caps participants at the configured maximum" do
      too_many = Array.new(ValidationLimits::PARTICIPANT_MAX + 1) { { user_id: SecureRandom.uuid, factor: 1.0 } }
      result = described_class.call(
        expense_id: expense_id,
        membership: user_membership,
        workspace_id: workspace[:id],
        description: nil,
        amount: nil,
        participants: too_many
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to eq("Too many participants (maximum #{ValidationLimits::PARTICIPANT_MAX})")
    end
  end
end
