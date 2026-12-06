# frozen_string_literal: true

require "spec_helper"

# Rack::Lint checks a response against the Rack 3 spec, which wants header
# names in lowercase. Roda's own responses are; these are the paths that
# build their headers by hand.
RSpec.describe "Responses built outside Roda's response object" do
  def app = Rack::Lint.new(super)

  let(:user) { TestFactories.user }
  let(:session) { TestFactories.session(user: user) }
  let(:headers) do
    { "HTTP_COOKIE" => "session_token=#{session[:token]}", "HTTP_X_CSRF_PROTECTION" => "1",
      "CONTENT_TYPE" => "application/json" }
  end
  let(:workspace) { TestFactories.workspace }
  let(:event) { TestFactories.event(workspace: workspace, user: user, name: "Original") }

  before do
    TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
    event
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
  end

  def rename(extra)
    put "/api/events/#{event[:id]}", { name: "Renamed" }.to_json, headers.merge(extra)
  end

  it "conform for a queued command and its resend" do
    numbers = { "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1" }

    rename(numbers)
    rename(numbers)

    expect(last_response.headers["sync-mutation-outcome"]).to eq("applied")
  end

  it "conform for a resend whose outcome was forgotten" do
    client = SecureRandom.uuid
    rename("HTTP_SYNC_CLIENT_ID" => client, "HTTP_SYNC_MUTATION_ID" => "1")
    rename("HTTP_SYNC_CLIENT_ID" => client, "HTTP_SYNC_MUTATION_ID" => "1", "HTTP_SYNC_ACKED_MUTATION_ID" => "1")

    expect(last_response.headers["sync-mutation-outcome"]).to eq("duplicate")
  end

  it "conform for a client that belongs to someone else" do
    client = SecureRandom.uuid
    DB[:sync_clients].insert(client_id: client, user_id: TestFactories.user[:id])

    rename("HTTP_SYNC_CLIENT_ID" => client, "HTTP_SYNC_MUTATION_ID" => "1")

    expect(last_response.status).to eq(403)
  end

  it "conform for an idempotent request and its replay" do
    key = { "HTTP_IDEMPOTENCY_KEY" => SecureRandom.uuid }

    rename(key)
    rename(key)

    expect(last_response.status).to eq(200)
  end

  it "conform for a client too old to serve" do
    rename("HTTP_X_CLIENT_VERSION" => "0")

    expect(last_response.status).to eq(426)
  end

  it "conform for a throttled request" do
    RateLimiter.configure!
    throttled = lambda do |env|
      env["rack.attack.match_data"] = { count: 11, limit: 10, period: 60, epoch_time: Time.now.to_i }
      Rack::Attack.throttled_responder.call(Rack::Attack::Request.new(env))
    end

    response = Rack::MockRequest.new(Rack::Lint.new(throttled)).get("/api/auth/login-link")

    expect(response.status).to eq(429)
  end
end
