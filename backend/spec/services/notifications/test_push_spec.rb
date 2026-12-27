# frozen_string_literal: true

require "spec_helper"

RSpec.describe Notifications::TestPush do
  let(:user) { TestFactories.user }

  describe ".call" do
    around do |example|
      APP_CONFIG.with(vapid_public_key: "stub-public", vapid_private_key: "stub-private") { example.run }
    end

    before { allow(WebPush).to receive(:payload_send) }

    it "fails when push is not configured" do
      APP_CONFIG.with(vapid_public_key: nil, vapid_private_key: nil) do
        result = described_class.call(user_id: user[:id])

        expect(result.failure?).to be true
        expect(result.failure.message).to match(/configured/i)
      end
    end

    it "fails when the user has no subscriptions" do
      result = described_class.call(user_id: user[:id])

      expect(result.failure?).to be true
      expect(result.failure.message).to match(/no push device/i)
    end

    it "delivers to each of the user's subscriptions synchronously" do
      PushSubscription.upsert(
        user_id: user[:id],
        endpoint: "https://push.example/a",
        p256dh_key: "pa",
        auth_key: "aa"
      )
      PushSubscription.upsert(
        user_id: user[:id],
        endpoint: "https://push.example/b",
        p256dh_key: "pb",
        auth_key: "ab"
      )

      result = described_class.call(user_id: user[:id])

      expect(result.success?).to be true
      expect(result.value!).to eq(devices: 2)
      expect(WebPush).to have_received(:payload_send).twice
    end

    context "with the endpoint of the device that asks" do
      let(:laptop) { "https://push.example/laptop" }
      let(:phone) { "https://push.example/phone" }

      before do
        [laptop, phone].each do |endpoint|
          PushSubscription.upsert(user_id: user[:id], endpoint: endpoint, p256dh_key: "p", auth_key: "a")
        end
      end

      it "sends to that device only" do
        result = described_class.call(user_id: user[:id], endpoint: phone)

        expect(result.value!).to eq(devices: 1)
        expect(WebPush).to have_received(:payload_send).once
        expect(WebPush).to have_received(:payload_send).with(hash_including(endpoint: phone))
      end

      it "fails when its push is refused, though another device's works" do
        refusal = instance_double(Net::HTTPResponse, code: "403", body: "BadJwtToken")
        allow(WebPush).to receive(:payload_send).with(hash_including(endpoint: phone))
                                                .and_raise(WebPush::Unauthorized.new(refusal, "push.example"))

        allow(APP_LOGGER).to receive(:warn)

        result = described_class.call(user_id: user[:id], endpoint: phone)

        expect(result.failure.message).to eq("Push delivery failed: push.example answered with status 403.")
        expect(APP_LOGGER).to have_received(:warn) { |&message| expect(message.call).to include("BadJwtToken") }
      end

      it "fails before the client gives up when the push service doesn't answer" do
        allow(WebPush).to receive(:payload_send) do |open_timeout:, ssl_timeout:, read_timeout:, **|
          expect(open_timeout + ssl_timeout + read_timeout).to be < 15
          raise Net::ReadTimeout
        end

        result = described_class.call(user_id: user[:id], endpoint: phone)

        expect(result.failure.message).to eq("Push delivery failed: the push service didn't answer in time.")
      end

      it "fails when the server doesn't have it" do
        result = described_class.call(user_id: user[:id], endpoint: "https://push.example/unknown")

        expect(result.failure.message).to include("wasn't registered")
        expect(WebPush).not_to have_received(:payload_send)
      end
    end

    it "reaches a subscription made for the previous key pair" do
      PushSubscription.upsert(
        user_id: user[:id],
        endpoint: "https://push.example/earlier",
        p256dh_key: "pe",
        auth_key: "ae",
        vapid_public_key: "earlier-public"
      )

      APP_CONFIG.with(previous_vapid_public_key: "earlier-public", previous_vapid_private_key: "earlier-private") do
        described_class.call(user_id: user[:id])
      end

      expect(WebPush).to have_received(:payload_send).with(
        hash_including(vapid: hash_including(public_key: "earlier-public", private_key: "earlier-private"))
      )
    end

    it "cleans up expired subscriptions and reports the issue" do
      PushSubscription.upsert(
        user_id: user[:id],
        endpoint: "https://push.example/expired",
        p256dh_key: "pe",
        auth_key: "ae"
      )
      fake_response = instance_double(Net::HTTPResponse, body: "expired", inspect: "<expired>")
      allow(WebPush).to receive(:payload_send).and_raise(
        WebPush::ExpiredSubscription.new(fake_response, "push.example")
      )

      result = described_class.call(user_id: user[:id])

      expect(result.failure?).to be true
      expect(result.failure.message).to match(/expired/i)
      remaining = DB[:push_subscriptions].where(user_id: user[:id]).count
      expect(remaining).to eq(0)
    end

    it "surfaces unexpected delivery errors" do
      PushSubscription.upsert(
        user_id: user[:id],
        endpoint: "https://push.example/broken",
        p256dh_key: "pb",
        auth_key: "ab"
      )
      allow(WebPush).to receive(:payload_send).and_raise(StandardError, "boom")

      result = described_class.call(user_id: user[:id])

      expect(result.failure?).to be true
      expect(result.failure.message).to match(/boom/i)
    end

    it "does not touch other users' subscriptions" do
      other = TestFactories.user
      PushSubscription.upsert(
        user_id: other[:id],
        endpoint: "https://push.example/other",
        p256dh_key: "po",
        auth_key: "ao"
      )

      result = described_class.call(user_id: user[:id])

      expect(result.failure?).to be true
      expect(WebPush).not_to have_received(:payload_send)
    end
  end
end
