# frozen_string_literal: true

require "spec_helper"

RSpec.describe Expenses::Revert do
  let(:workspace) { TestFactories.workspace }
  let(:creator) { TestFactories.user }
  let(:other) { TestFactories.user }
  let(:membership) do
    row = TestFactories.workspace_membership(workspace: workspace, user: creator)
    WorkspaceMembership.find(row[:id])
  end
  let(:other_membership) do
    row = TestFactories.workspace_membership(workspace: workspace, user: other)
    WorkspaceMembership.find(row[:id])
  end
  let(:event) do
    e = TestFactories.event(workspace: workspace, user: creator)
    DB[:events].where(id: e[:id]).update(start_date: Date.new(2026, 1, 1), end_date: Date.new(2026, 1, 3))
    DB[:events].where(id: e[:id]).first
  end

  def create_and_settle_expense(amount: 30)
    TestFactories.attendance(event: event, user: creator) unless Attendance.find_by_event_and_user(event[:id], creator[:id])
    TestFactories.attendance(event: event, user: other) unless Attendance.find_by_event_and_user(event[:id], other[:id])
    expense_id = Expenses::Create.call(
      event_id: event[:id],
      membership: membership,
      user_id: creator[:id],
      workspace_id: workspace[:id],
      description: "Dinner",
      amount: amount,
      start_date: "2026-01-01",
      end_date: "2026-01-01"
    ).value![:objects].find { |o| o[:objectType] == "expense" }[:id]

    Settlements::Create.call(event_id: event[:id], membership: membership, workspace_id: workspace[:id])
    expense_id
  end

  it "reverts after a 3-attendee settlement (regression for e2e chain flow)" do
    third = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: third)
    TestFactories.attendance(event: event, user: creator)
    TestFactories.attendance(event: event, user: other)
    TestFactories.attendance(event: event, user: third)
    expense_id = Expenses::Create.call(
      event_id: event[:id],
      membership: membership,
      user_id: creator[:id],
      workspace_id: workspace[:id],
      description: "Groceries",
      amount: 90,
      start_date: "2026-01-01",
      end_date: "2026-01-03"
    ).value![:objects].find { |o| o[:objectType] == "expense" }[:id]

    expect(Settlements::Create.call(event_id: event[:id], membership: membership, workspace_id: workspace[:id]).success?).to be true
    expect(described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id]).success?).to be true
  end

  it "creates a mirror-image expense linked to the original" do
    expense_id = create_and_settle_expense(amount: 30)

    result = described_class.call(
      expense_id: expense_id,
      membership: membership,
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
    revert_row = DB[:expenses].where(reverts_expense_id: expense_id).first
    expect(revert_row).not_to be_nil
    expect(revert_row[:amount].to_f).to eq(-30.0)
    expect(revert_row[:user_id]).to eq(creator[:id])
    expect(revert_row[:description]).to start_with("Reverts:")
    expect(revert_row[:settlement_id]).to be_nil
  end

  it "copies participants and factors from the original" do
    expense_id = create_and_settle_expense(amount: 60)
    DB[:expense_participants].where(expense_id: expense_id).delete
    DB[:expense_participants].insert(id: SecureRandom.uuid, expense_id: expense_id, user_id: creator[:id], factor: 1, created_at: Time.now, updated_at: Time.now)
    DB[:expense_participants].insert(id: SecureRandom.uuid, expense_id: expense_id, user_id: other[:id], factor: 2, created_at: Time.now, updated_at: Time.now)

    described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])

    revert_row = DB[:expenses].where(reverts_expense_id: expense_id).first
    participants = ExpenseParticipant.for_expense(revert_row[:id]).sort_by(&:factor)
    expect(participants.map { |p| [p.user_id.to_s, p.factor] }).to eq(
      [[creator[:id].to_s, 1.0], [other[:id].to_s, 2.0]]
    )
  end

  it "refuses when the caller is a workspace member but not the actor, subject, event owner, or admin" do
    expense_id = create_and_settle_expense(amount: 30)

    result = described_class.call(
      expense_id: expense_id,
      membership: other_membership,
      workspace_id: workspace[:id]
    )

    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(403)
    expect(result.failure.reason).to eq("not_revert_authority")
  end

  it "allows a workspace admin to revert" do
    admin = TestFactories.user
    admin_membership = WorkspaceMembership.find(
      TestFactories.workspace_membership(workspace: workspace, user: admin, role: "admin")[:id]
    )
    expense_id = create_and_settle_expense(amount: 30)

    result = described_class.call(
      expense_id: expense_id,
      membership: admin_membership,
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
  end

  it "allows the actor who originally filed the expense to revert it" do
    # `other` files an expense for `creator` — `other` is the actor (creator
    # of the row), `creator` is the subject (whose expense it is).
    membership # ensure creator's workspace membership exists
    TestFactories.attendance(event: event, user: creator)
    expense_id = Expenses::Create.call(
      event_id: event[:id],
      membership: other_membership,
      user_id: creator[:id],
      workspace_id: workspace[:id],
      description: "Filed on someone else's behalf",
      amount: 20,
      start_date: "2026-01-01",
      end_date: "2026-01-01"
    ).value![:objects].find { |o| o[:objectType] == "expense" }[:id]
    Settlements::Create.call(event_id: event[:id], membership: membership, workspace_id: workspace[:id])

    result = described_class.call(
      expense_id: expense_id,
      membership: other_membership,
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
  end

  it "refuses to revert an unsettled expense — edit or delete it instead" do
    TestFactories.attendance(event: event, user: creator)
    unsettled_id = Expenses::Create.call(
      event_id: event[:id],
      membership: membership,
      user_id: creator[:id],
      workspace_id: workspace[:id],
      description: "Lunch",
      amount: 10,
      start_date: "2026-01-01",
      end_date: "2026-01-01"
    ).value![:objects].find { |o| o[:objectType] == "expense" }[:id]

    result = described_class.call(expense_id: unsettled_id, membership: membership, workspace_id: workspace[:id])
    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(403)
  end

  it "refuses to revert a revert" do
    expense_id = create_and_settle_expense(amount: 30)
    described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])
    revert_id = DB[:expenses].where(reverts_expense_id: expense_id).get(:id)

    result = described_class.call(expense_id: revert_id, membership: membership, workspace_id: workspace[:id])
    expect(result.failure?).to be true
  end

  it "still refuses when the revert itself has been settled (no infinite ledger oscillation)" do
    expense_id = create_and_settle_expense(amount: 30)
    described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])
    revert_id = DB[:expenses].where(reverts_expense_id: expense_id).get(:id)
    Settlements::Create.call(event_id: event[:id], membership: membership, workspace_id: workspace[:id])

    result = described_class.call(expense_id: revert_id, membership: membership, workspace_id: workspace[:id])
    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(403)
  end

  it "refuses to revert the same expense twice" do
    expense_id = create_and_settle_expense(amount: 30)
    described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])

    result = described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])
    expect(result.failure?).to be true
    expect(result.failure.message).to eq("This expense has already been reverted")
  end

  it "refuses to revert when the event has no dates" do
    expense_id = create_and_settle_expense(amount: 30)
    DB[:events].where(id: event[:id]).update(start_date: nil, end_date: nil)

    result = described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])
    expect(result.failure?).to be true
    expect(result.failure.message).to include("missing dates")
  end

  it "refuses when the original is deleted meanwhile" do
    expense_id = create_and_settle_expense(amount: 30)
    allow(Event).to receive(:lock_result).and_wrap_original do |lock, id|
      DB[:expenses].where(id: expense_id).delete
      lock.call(id)
    end

    result = described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])

    expect(result.failure.http_status).to eq(404)
    expect(DB[:audit_log_entries].where(service: "Expenses::Revert").count).to eq(1)
  end

  it "[SYNC-G-506] refuses when the settlement is deleted at the same moment", :committed do
    # Its threads outlive a mutant that timed out and stall the run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")
    expense_id = create_and_settle_expense(amount: 30)
    settlement_id = DB[:settlements].get(:id)
    result = nil
    race = SyncInterleaving.new(
      delete: lambda { |writer|
        DB.transaction do
          Settlements::Delete.call(settlement_id: settlement_id, membership: membership, workspace_id: workspace[:id])
          writer.pause
        end
      },
      revert: lambda { |_writer|
        result = described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])
      }
    )

    race.advance(:delete)
    race.advance(:revert)
    race.finish

    expect(result.failure.reason).to eq("not_settled")
    expect(DB[:expenses].exclude(reverts_expense_id: nil).count).to eq(0)
  end

  describe "once the settlement is deleted" do
    let(:expense_id) { create_and_settle_expense(amount: 30) }
    let(:revert_id) { DB[:expenses].where(reverts_expense_id: expense_id).get(:id) }
    let(:given) { { expense_id: expense_id, membership: membership, workspace_id: workspace[:id] } }

    before do
      described_class.call(**given)
      revert_id
      Settlements::Delete.call(settlement_id: DB[:settlements].get(:id), membership: membership, workspace_id: workspace[:id])
    end

    it "is deleted along with the expense, so its amount doesn't stay behind" do
      result = Expenses::Delete.call(**given)

      expect(result.value![:deleted]).to contain_exactly(
        { objectType: "expense", id: expense_id.to_s },
        { objectType: "expense", id: revert_id.to_s }
      )
      expect(DB[:expenses].count).to eq(0)
      expect(DB[:audit_log_entries].where(service: "Expenses::Delete").get(:action_params)["revert_expense_id"])
        .to eq(revert_id.to_s)
    end

    it "keeps the expense from being edited, as it would no longer offset it" do
      result = Expenses::Update.call(**given, description: nil, amount: 50)

      expect(result.failure.reason).to eq("reverted")
      expect(DB[:expenses].where(id: expense_id).get(:amount)).to eq(30)
    end

    it "is known to the app" do
      pool = PoolSerializer.new(membership: membership)
      pool.add(:expense, [Expense.find(expense_id)])

      expect(pool.to_a.find { |object| object[:id] == expense_id }[:permissions])
        .to include(edit: { allowed: false, reason: "reverted" }, delete: { allowed: true })
    end
  end

  it "refuses to delete the expense while the settlement counts it, as reverted already" do
    given = { expense_id: create_and_settle_expense(amount: 30), membership: membership, workspace_id: workspace[:id] }
    described_class.call(**given)

    expect(Expenses::Delete.call(**given).failure.reason).to eq("settled_and_reverted")
  end

  it "re-broadcasts the original so clients refresh its permissions" do
    expense_id = create_and_settle_expense(amount: 30)

    broadcast_ids = []
    allow(Broadcaster).to receive(:object_changed) do |_type, id, **_kw|
      broadcast_ids << id.to_s
    end

    described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])

    expect(broadcast_ids).to include(expense_id.to_s)
  end
end
