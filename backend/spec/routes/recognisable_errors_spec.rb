# frozen_string_literal: true

require "spec_helper"

# The app takes any other error page for one of a captive portal, and sends
# the request again (wasAnsweredElsewhere in frontend/src/api/networkError.ts)
RSpec.describe "Errors the app can recognise as the server's" do
  let(:user) { TestFactories.user }
  let(:session) { TestFactories.session(user: user) }
  let(:cookie) { { "HTTP_COOKIE" => "session_token=#{session[:token]}" } }
  let(:signed_in) { cookie.merge("HTTP_X_CSRF_PROTECTION" => "1") }
  let(:unknown_id) { SecureRandom.uuid }

  {
    "no session" => [401, -> { get "/api/auth/me" }],
    "no CSRF header" => [403, -> { delete "/api/events/#{unknown_id}", {}, cookie }],
    "an unknown object" => [404, -> { delete "/api/events/#{unknown_id}", {}, signed_in }],
    "an unknown path" => [404, -> { get "/api/nowhere", {}, signed_in }],
    "an outdated app" => [426, -> { get "/api/auth/me", {}, { "HTTP_X_CLIENT_VERSION" => "0" } }]
  }.each do |reason, (status, request)|
    it "marks the answer to #{reason}" do
      instance_exec(&request)

      expect(last_response.status).to eq(status)
      json = last_response.content_type.to_s.start_with?("application/json")
      expect(json || last_response.headers.key?("X-Request-ID")).to be(true)
    end
  end
end
