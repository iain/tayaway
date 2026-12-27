# frozen_string_literal: true

require "spec_helper"

RSpec.describe Notifications::PushSubscriptions::Register do
  let(:user) { TestFactories.user }

  describe ".call" do
    it "stores a new subscription row" do
      result = described_class.call(
        user_id: user[:id],
        endpoint: "https://web.push.apple.com/abc",
        p256dh_key: "p256dh-test",
        auth_key: "auth-test",
        user_agent: "Mozilla/5.0"
      )

      expect(result.success?).to be true
      row = DB[:push_subscriptions].where(user_id: user[:id]).first
      expect(row[:endpoint]).to eq("https://web.push.apple.com/abc")
      expect(row[:user_agent]).to eq("Mozilla/5.0")
    end

    it "returns the VAPID public key so the page can confirm it matches" do
      APP_CONFIG.with(vapid_public_key: "k-public") do
        result = described_class.call(
          user_id: user[:id],
          endpoint: "https://web.push.apple.com/abc",
          p256dh_key: "p", auth_key: "a"
        )

        expect(result.value!).to include(ok: true, vapidPublicKey: "k-public")
      end
    end

    it "removes the user's own subscriptions it replaces, and keeps the one it registers" do
      other = TestFactories.user
      PushSubscription.upsert(user_id: user[:id], endpoint: "https://web.push.apple.com/old", p256dh_key: "p", auth_key: "a")
      PushSubscription.upsert(user_id: other[:id], endpoint: "https://web.push.apple.com/other", p256dh_key: "p", auth_key: "a")

      described_class.call(
        user_id: user[:id],
        endpoint: "https://web.push.apple.com/new",
        p256dh_key: "p", auth_key: "a",
        replaces: %w[https://web.push.apple.com/old https://web.push.apple.com/other https://web.push.apple.com/new]
      )

      expect(DB[:push_subscriptions].where(user_id: user[:id]).select_map(:endpoint)).to eq(["https://web.push.apple.com/new"])
      expect(DB[:push_subscriptions].where(user_id: other[:id]).count).to eq(1)
    end

    def register(endpoint)
      described_class.call(user_id: user[:id], endpoint: endpoint, p256dh_key: "p", auth_key: "a")
    end

    %w[
      https://fcm.googleapis.com/fcm/send/abc
      https://jmt17.google.com/fcm/send/abc
      https://updates.push.services.mozilla.com/wpush/v2/abc
      https://web.push.apple.com/abc
      https://wns2-am3p.notify.windows.com/w/?token=abc
    ].each do |endpoint|
      it "accepts #{endpoint}" do
        expect(register(endpoint).success?).to be true
      end
    end

    [
      "http://web.push.apple.com/abc",
      "https://web.push.apple.com:8443/abc",
      "https://user@web.push.apple.com/abc",
      "https://web.push.apple.com.example.com/abc",
      "https://notpush.apple.com/abc",
      "https://example.com/https://web.push.apple.com/abc",
      "https://localhost/abc",
      "https://web.push.apple.com/a b",
      "web.push.apple.com/abc",
      "mailto:web@push.apple.com"
    ].each do |endpoint|
      it "rejects #{endpoint}, as no browser's push service gives it out" do
        result = register(endpoint)

        expect(result.failure?).to be true
        expect(result.failure.message).to include("push service")
        expect(DB[:push_subscriptions].count).to eq(0)
      end
    end

    it "rejects an empty endpoint" do
      result = described_class.call(
        user_id: user[:id],
        endpoint: "",
        p256dh_key: "p", auth_key: "a"
      )

      expect(result.failure?).to be true
      expect(result.failure.message).to include("endpoint")
    end

    it "rejects a nil endpoint" do
      result = described_class.call(
        user_id: user[:id],
        endpoint: nil,
        p256dh_key: "p", auth_key: "a"
      )

      expect(result.failure?).to be true
    end
  end
end
