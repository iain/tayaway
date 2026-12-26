# frozen_string_literal: true

require "spec_helper"

RSpec.describe Settlements::Delete do
  let(:workspace) { TestFactories.workspace }
  let(:creator) { TestFactories.user }
  let(:event_owner) { TestFactories.user }
  let(:other_user) { TestFactories.user }
  let(:event) { TestFactories.event(workspace: workspace, user: event_owner) }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  # -- test helper used across examples
  def create_settlement(user_row: creator, with_expense: false, with_transfer: false, previous_settlement_id: nil)
    settlement_id = SecureRandom.uuid
    now = Time.now
    DB[:settlements].insert(
      id: settlement_id,
      event_id: event[:id],
      user_id: user_row[:id],
      previous_settlement_id: previous_settlement_id,
      created_at: now,
      updated_at: now
    )

    if with_expense
      expense_id = SecureRandom.uuid
      DB[:expenses].insert(
        id: expense_id,
        event_id: event[:id],
        user_id: creator[:id],
        settlement_id: settlement_id,
        description: "Lunch",
        amount: 30.0,
        start_date: Date.new(2026, 1, 1),
        end_date: Date.new(2026, 1, 1),
        created_at: now,
        updated_at: now
      )
    end

    if with_transfer
      transfer_id = SecureRandom.uuid
      DB[:settlement_transfers].insert(
        id: transfer_id,
        settlement_id: settlement_id,
        from_user_id: other_user[:id],
        to_user_id: creator[:id],
        amount: 15.0,
        created_at: now,
        updated_at: now
      )
    end

    settlement_id
  end
  it "returns 404 when settlement not found" do
    result = described_class.call(
      settlement_id: SecureRandom.uuid,
      membership: membership_for(creator),
      workspace_id: workspace[:id]
    )

    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(404)
  end

  it "returns 403 when user is neither creator nor event owner" do
    settlement_id = create_settlement

    result = described_class.call(
      settlement_id: settlement_id,
      membership: membership_for(other_user),
      workspace_id: workspace[:id]
    )

    expect(result.failure?).to be true
    expect(result.failure.http_status).to eq(403)
    expect(result.failure.reason).to eq("not_creator_or_event_owner")
  end

  it "allows the settlement creator to delete" do
    settlement_id = create_settlement

    result = described_class.call(
      settlement_id: settlement_id,
      membership: membership_for(creator),
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
    expect(DB[:settlements].where(id: settlement_id).count).to eq(0)
  end

  it "allows the event owner to delete" do
    settlement_id = create_settlement

    result = described_class.call(
      settlement_id: settlement_id,
      membership: membership_for(event_owner),
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
    expect(DB[:settlements].where(id: settlement_id).count).to eq(0)
  end

  it "[SYNC-G-506] leaves everything alone when someone else deleted it at the same moment", :committed do
    # Its threads outlive a mutant that timed out and stall the run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")
    earlier_id = create_settlement(with_transfer: true)
    settlement_id = create_settlement(previous_settlement_id: earlier_id)
    transfers = DB[:settlement_transfers].where(settlement_id: earlier_id)
    transfers.update(superseded_at: Time.now)
    given = { settlement_id: settlement_id, membership: membership_for(event_owner), workspace_id: workspace[:id] }
    result = nil
    race = SyncInterleaving.new(
      first: lambda { |writer|
        DB.transaction do
          described_class.call(**given)
          # As a settlement that follows the earlier one does
          transfers.update(superseded_at: Time.now)
          writer.pause
        end
      },
      second: ->(_writer) { result = described_class.call(**given) }
    )

    race.advance(:first)
    race.advance(:second)
    race.finish

    expect(transfers.get(:superseded_at)).not_to be_nil
    expect(result.failure.http_status).to eq(410).or eq(404)
  end

  it "unlocks expenses (clears settlement_id) when deleting" do
    settlement_id = create_settlement(with_expense: true)
    expense = DB[:expenses].where(settlement_id: settlement_id).first

    described_class.call(
      settlement_id: settlement_id,
      membership: membership_for(creator),
      workspace_id: workspace[:id]
    )

    updated = DB[:expenses].where(id: expense[:id]).first
    expect(updated[:settlement_id]).to be_nil
  end

  it "returns deleted items including the settlement and its transfers" do
    settlement_id = create_settlement(with_transfer: true)
    transfer = DB[:settlement_transfers].where(settlement_id: settlement_id).first

    result = described_class.call(
      settlement_id: settlement_id,
      membership: membership_for(creator),
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
    deleted = result.value![:deleted]
    expect(deleted).to include(hash_including(objectType: "settlement", id: settlement_id.to_s))
    expect(deleted).to include(hash_including(objectType: "settlementTransfer", id: transfer[:id].to_s))
  end
end
