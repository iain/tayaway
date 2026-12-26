# frozen_string_literal: true

require "spec_helper"

# Sent as the app does, with the numbers that make each request run in
# SyncMutation's transaction. Committed, since inside the cleaner's transaction
# Sequel makes every other one a savepoint, which hides a rollback that goes
# too far.
RSpec.describe "Refused settlement changes", :committed do
  let(:user) { TestFactories.user }
  let(:other_user) { TestFactories.user }
  let(:workspace) { TestFactories.workspace }
  let(:event) { TestFactories.event(workspace: workspace, user: user) }
  let(:settlement) { TestFactories.settlement(event: event, user: user) }
  let(:transfer) { TestFactories.settlement_transfer(settlement: settlement, from_user: other_user, to_user: user) }
  let(:headers) do
    { "HTTP_COOKIE" => "session_token=#{TestFactories.session(user: user)[:token]}",
      "HTTP_X_CSRF_PROTECTION" => "1", "CONTENT_TYPE" => "application/json",
      "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1" }
  end

  before { TestFactories.workspace_membership(workspace: workspace, user: user) }

  def answer
    [last_response.status, JSON.parse(last_response.body)["error"]]
  end

  def while_someone_settles_again
    # Its threads outlive a mutant that timed out and stall the run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")
    race = SyncInterleaving.new(
      first: lambda { |writer|
        DB.transaction do
          DB[:events].where(id: event[:id]).for_update.first
          TestFactories.settlement(event: event, user: other_user, previous: settlement)
          DB[:settlement_transfers].where(settlement_id: settlement[:id]).update(superseded_at: Time.now)
          writer.pause
        end
      },
      second: ->(_writer) { yield }
    )
    race.advance(:first)
    race.advance(:second)
    race.finish
  end

  it "says why an event can't be settled, and records it" do
    post "/api/settlements", { event_id: event[:id] }.to_json, headers

    expect(answer).to eq([400, "Event must have dates set before settling expenses"])
    expect(DB[:audit_log_entries].where(service: "Settlements::Create").count).to eq(1)
  end

  it "says why a settlement can't be deleted, rather than that it's gone" do
    headers
    transfer

    while_someone_settles_again { delete "/api/settlements/#{settlement[:id]}", {}, headers }

    expect(answer).to eq([403, Policy.refused(:not_tip).message])
    expect(DB[:settlements].where(id: settlement[:id]).count).to eq(1)
  end

  it "says why a transfer can't be marked as paid" do
    headers
    path = "/api/settlements/transfers/#{transfer[:id]}"

    while_someone_settles_again { put path, { paid: true }.to_json, headers }

    expect(answer).to eq([403, Policy.refused(:superseded).message])
  end

  it "says why a balance can't be marked as paid" do
    put "/api/settlements/net-transfers/mark-paid?workspace_id=#{workspace[:id]}",
        { counterparty: other_user[:id], expected_amount: 10 }.to_json, headers

    expect(answer).to eq([409, "Nothing to settle — no active balance with this person"])
  end

  it "says why a balance can't be marked as unpaid" do
    put "/api/settlements/net-transfers/mark-unpaid?workspace_id=#{workspace[:id]}",
        { counterparty: other_user[:id], transfer_ids: [transfer[:id]] }.to_json, headers

    expect(answer).to eq([409, "Nothing to unmark — these transfers aren't paid or don't match this pair"])
  end
end
