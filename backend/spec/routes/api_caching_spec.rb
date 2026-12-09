# frozen_string_literal: true

require "spec_helper"

RSpec.describe "[SYNC-G-1012] API answers and caches" do
  let(:user) { TestFactories.user }
  let(:session) { TestFactories.session(user: user) }
  let(:workspace) { TestFactories.workspace }

  before { TestFactories.workspace_membership(workspace: workspace, user: user, role: "owner") }

  def auth_env
    {
      "HTTP_COOKIE" => "session_token=#{session[:token]}",
      "HTTP_X_CSRF_PROTECTION" => "1",
      "CONTENT_TYPE" => "application/json"
    }
  end

  it "tells every cache not to keep a read" do
    get "/api/auth/me", {}, auth_env

    expect(last_response.status).to eq(200)
    expect(last_response.headers["Cache-Control"]).to eq("no-store")
  end

  it "tells every cache not to keep a mutation's answer, which confirms it" do
    post "/api/events", { workspace_id: workspace[:id], name: "Uncached" }.to_json, auth_env

    expect(last_response.status).to eq(201)
    expect(last_response.headers["Cache-Control"]).to eq("no-store")
  end

  it "tells every cache not to keep a refusal, which a retry must not meet again" do
    post "/api/events", { workspace_id: workspace[:id], name: "Refused" }.to_json, auth_env.except("HTTP_COOKIE")

    expect(last_response.status).to eq(401)
    expect(last_response.headers["Cache-Control"]).to eq("no-store")
  end
end
