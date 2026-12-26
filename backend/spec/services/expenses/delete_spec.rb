# frozen_string_literal: true

require "spec_helper"

RSpec.describe Expenses::Delete do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:other_user) { TestFactories.user }
  let(:event) { TestFactories.event(workspace: workspace, user: user) }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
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
      description: "Dinner",
      amount: 20.0,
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
      workspace_id: workspace[:id]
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
      workspace_id: workspace[:id]
    )

    expect(result.failure?).to be true
    expect(result.failure.reason).to eq("settled")
  end

  describe "[SYNC-G-506] while someone settles the event", :committed do
    let(:membership) { membership_for(user) }
    let(:expense_id) { create_expense }
    let(:results) { {} }

    before do
      # Its threads outlive a mutant that timed out and stall the run
      skip "not under mutation testing" if ENV.key?("MUTATION_RUN")
      day = Date.new(2026, 1, 1)
      DB[:events].where(id: event[:id]).update(start_date: day, end_date: day)
      TestFactories.attendance(event: event, user: user)
      expense_id
      membership
    end

    def settle
      results[:settle] = Settlements::Create.call(event_id: event[:id], membership: membership, workspace_id: workspace[:id])
    end

    def delete
      results[:delete] = described_class.call(expense_id: expense_id, membership: membership, workspace_id: workspace[:id])
    end

    it "refuses an expense that the settlement counted" do
      race = SyncInterleaving.new(
        settle: lambda { |writer|
          DB.transaction do
            settle
            writer.pause
          end
        },
        delete: ->(_writer) { delete }
      )

      race.advance(:settle)
      race.advance(:delete)
      race.finish

      expect(results[:delete].failure.reason).to eq("settled")
      expect(DB[:expenses].where(id: expense_id).get(:settlement_id)).not_to be_nil
    end

    it "keeps an expense out of the settlement when its delete came first" do
      race = SyncInterleaving.new(
        delete: lambda { |writer|
          allow(Expense).to receive(:lock_result).and_wrap_original do |lock, *args|
            lock.call(*args).tap { writer.pause }
          end
          delete
        },
        settle: ->(_writer) { settle }
      )

      race.advance(:delete)
      race.advance(:settle)
      race.finish

      expect(results[:delete].success?).to be true
      expect(results[:settle].failure.message).to eq("No unsettled expenses to settle")
    end
  end

  it "lets another workspace member delete an expense on the owner's behalf" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(other_user),
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
    expect(DB[:expenses].where(id: expense_id).count).to eq(0)
  end

  it "deletes the expense and returns deleted payload" do
    expense_id = create_expense

    result = described_class.call(
      expense_id: expense_id,
      membership: membership_for(user),
      workspace_id: workspace[:id]
    )

    expect(result.success?).to be true
    expect(result.value![:deleted]).to eq([{ objectType: "expense", id: expense_id.to_s }])
    expect(DB[:expenses].where(id: expense_id).count).to eq(0)
  end
end
