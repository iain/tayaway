# frozen_string_literal: true

require "spec_helper"

RSpec.describe "Auth logout endpoint" do
  let(:user) { TestFactories.user }
  let(:session) { TestFactories.session(user: user) }
  let(:auth_cookie) { { "HTTP_COOKIE" => "session_token=#{session[:token]}" } }
  let(:csrf_header) { { "HTTP_X_CSRF_PROTECTION" => "1" } }
  let(:auth_headers) { auth_cookie.merge(csrf_header) }

  describe "POST /api/auth/logout" do
    it "returns 401 without auth" do
      post "/api/auth/logout", {}, csrf_header

      expect(last_response.status).to eq(401)
    end

    it "deletes the session from the database" do
      post "/api/auth/logout", {}, auth_headers

      expect(last_response.status).to eq(200)
      expect(DB[:sessions].where(id: session[:id]).count).to eq(0)
    end

    # doc/sync/protocol-redesign.md, section 6: mutation numbers are kept
    # while the client is signed in.
    it "forgets the signing-out client's mutation numbers" do
      client_id = SecureRandom.uuid
      DB[:sync_clients].insert(client_id: client_id, user_id: user[:id], last_mutation_id: 3)

      post "/api/auth/logout", {}, auth_headers.merge("HTTP_SYNC_CLIENT_ID" => client_id)

      expect(DB[:sync_clients].where(client_id: client_id).count).to eq(0)
    end

    it "leaves another user's client alone" do
      client_id = SecureRandom.uuid
      DB[:sync_clients].insert(client_id: client_id, user_id: TestFactories.user[:id])

      post "/api/auth/logout", {}, auth_headers.merge("HTTP_SYNC_CLIENT_ID" => client_id)

      expect(DB[:sync_clients].where(client_id: client_id).count).to eq(1)
    end

    describe "with the push endpoint of the browser that signs out" do
      let(:endpoint) { "https://push.example/this-browser" }

      def subscribe(owner, endpoint)
        PushSubscription.upsert(user_id: owner[:id], endpoint: endpoint, p256dh_key: "p", auth_key: "a")
      end

      def sign_out
        post "/api/auth/logout", { pushEndpoint: endpoint }.to_json, auth_headers.merge("CONTENT_TYPE" => "application/json")
      end

      it "stops push there, and leaves the user's other devices alone" do
        subscribe(user, endpoint)
        subscribe(user, "https://push.example/phone")

        sign_out

        expect(PushSubscription.for_user(user[:id]).map(&:endpoint)).to eq(["https://push.example/phone"])
      end

      # The user is told to try again, which needs the session
      it "keeps the session when that fails" do
        allow(PushSubscription).to receive(:delete_by_endpoint).and_raise(Sequel::DatabaseError)

        sign_out

        expect(last_response.status).to eq(500)
        expect(DB[:sessions].where(id: session[:id]).count).to eq(1)
      end

      it "leaves another user's subscription alone" do
        other = TestFactories.user
        subscribe(other, endpoint)

        sign_out

        expect(last_response.status).to eq(200)
        expect(PushSubscription.for_user(other[:id]).length).to eq(1)
      end
    end

    it "clears the session cookie with all required attributes" do
      post "/api/auth/logout", {}, auth_headers

      set_cookie_header = last_response.headers["set-cookie"] || last_response.headers["Set-Cookie"]
      expect(set_cookie_header).not_to be_nil

      expect(set_cookie_header).to include("session_token=;")
      expect(set_cookie_header).to match(/path=\//i)
      expect(set_cookie_header).to match(/httponly/i)
      expect(set_cookie_header).to match(/samesite=lax/i)
      # Cookie expiry set to epoch (Jan 1 1970) to instruct browser to delete it
      expect(set_cookie_header).to match(/expires=.*1970/i)
    end
  end
end
