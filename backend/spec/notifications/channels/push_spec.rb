# frozen_string_literal: true

require "spec_helper"

RSpec.describe Notifications::Channels::Push do
  let(:user) { TestFactories.user }
  let(:earlier_keys) { { vapid_public_key: "earlier-public", vapid_private_key: "earlier-private" } }
  let(:current_keys) { { vapid_public_key: "current-public", vapid_private_key: "current-private" } }
  let(:previous_keys) { { previous_vapid_public_key: "earlier-public", previous_vapid_private_key: "earlier-private" } }
  let(:kind_class) do
    Class.new do
      def self.push_payload(title:) = { title: title }
    end
  end

  before { allow(WebPush).to receive(:payload_send) }

  def subscribe(endpoint)
    Notifications::PushSubscriptions::Register.call(
      user_id: user[:id], endpoint: endpoint, p256dh_key: "p", auth_key: "a"
    )
  end

  def deliver
    described_class.deliver_later(kind_class: kind_class, user_id: user[:id], data: { title: "Hi" })
  end

  # The key pair each subscription was sent to with
  def pairs_used
    pairs = {}
    expect(WebPush).to have_received(:payload_send).at_least(:once) do |endpoint:, vapid:, **|
      pairs[endpoint] = vapid.values_at(:public_key, :private_key)
    end
    pairs
  end

  it "sends with the key pair each subscription was made for, while the previous pair is kept" do
    APP_CONFIG.with(earlier_keys) { subscribe("https://web.push.apple.com/earlier") }

    APP_CONFIG.with(current_keys.merge(previous_keys)) do
      subscribe("https://web.push.apple.com/current")
      deliver
    end

    expect(pairs_used).to eq(
      "https://web.push.apple.com/earlier" => %w[earlier-public earlier-private],
      "https://web.push.apple.com/current" => %w[current-public current-private]
    )
  end

  it "counts a subscription without a known key as made for the previous pair" do
    PushSubscription.upsert(user_id: user[:id], endpoint: "https://web.push.apple.com/unknown", p256dh_key: "p", auth_key: "a")

    APP_CONFIG.with(current_keys.merge(previous_keys)) { deliver }

    expect(pairs_used).to eq("https://web.push.apple.com/unknown" => %w[earlier-public earlier-private])
  end

  it "sends with the current pair when there is no previous one" do
    PushSubscription.upsert(user_id: user[:id], endpoint: "https://web.push.apple.com/unknown", p256dh_key: "p", auth_key: "a")

    APP_CONFIG.with(current_keys) { deliver }

    expect(pairs_used).to eq("https://web.push.apple.com/unknown" => %w[current-public current-private])
  end

  it "uses the current pair once a browser registers its subscription again" do
    APP_CONFIG.with(earlier_keys) { subscribe("https://web.push.apple.com/same") }

    APP_CONFIG.with(current_keys.merge(previous_keys)) do
      subscribe("https://web.push.apple.com/same")
      deliver
    end

    expect(pairs_used).to eq("https://web.push.apple.com/same" => %w[current-public current-private])
  end

  it "still runs a job queued before it was given the key" do
    APP_CONFIG.with(current_keys) do
      described_class::DeliveryJob.run({ "endpoint" => "https://web.push.apple.com/a", "p256dh_key" => "p", "auth_key" => "a", "payload" => "{}" })
    end

    expect(pairs_used).to eq("https://web.push.apple.com/a" => %w[current-public current-private])
  end
end
