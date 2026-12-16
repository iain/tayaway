# frozen_string_literal: true

require "spec_helper"

RSpec.describe "POST /api/sync/reports" do
  let(:user) { TestFactories.user }
  let(:session) { TestFactories.session(user: user) }
  let(:headers) do
    { "HTTP_COOKIE" => "session_token=#{session[:token]}", "HTTP_X_CSRF_PROTECTION" => "1",
      "CONTENT_TYPE" => "application/json", "HTTP_X_CLIENT_VERSION" => "3" }
  end
  let(:client_id) { SecureRandom.uuid }

  def report(reports)
    post "/api/sync/reports", { clientId: client_id, reports: reports }.to_json, headers
  end

  it "[SYNC-G-1102] stores a batch of sync health reports" do
    report([{ kind: "rejection", details: { status: 422, objectType: "expense" } },
            { kind: "replay", details: { count: 3, ms: 840 } }]
          )

    expect(last_response.status).to eq(204)
    expect(DB[:sync_client_reports].where(user_id: user[:id]).select_map(:kind)).to contain_exactly("rejection", "replay")
  end

  it "[SYNC-G-1107] keeps only codes and counts, never content" do
    report([{ kind: "rejection", details: { status: 422, reason: "My secret diary entry", body: { name: "x" } } }])

    details = DB[:sync_client_reports].where(user_id: user[:id]).get(:details)
    expect(details.to_h).to eq("status" => 422)
  end

  it "drops kinds it doesn't know and long or odd values" do
    report([{ kind: "anything", details: {} },
            { kind: "apply_failure", details: { objectType: "this is not a type name at all, it is a sentence" } }]
          )

    rows = DB[:sync_client_reports].where(user_id: user[:id]).all
    expect(rows.map { |r| r[:kind] }).to eq(["apply_failure"])
    expect(rows.first[:details].to_h).to eq({})
  end

  it "caps a batch" do
    report(Array.new(80) { { kind: "stuck", details: { attempts: 5 } } })

    expect(DB[:sync_client_reports].where(user_id: user[:id]).count).to eq(Sync::RecordReports::MAX_PER_BATCH)
  end

  it "needs a signed-in user" do
    post "/api/sync/reports", { reports: [] }.to_json, headers.except("HTTP_COOKIE")

    expect(last_response.status).to eq(401)
  end
end
