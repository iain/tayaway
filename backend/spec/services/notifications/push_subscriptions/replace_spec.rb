# frozen_string_literal: true

require "spec_helper"

RSpec.describe Notifications::PushSubscriptions::Replace do
  let(:user) { TestFactories.user }
  let(:old_endpoint) { "https://push.example.com/old" }
  let(:new_endpoint) { "https://push.example.com/new" }

  def register(owner, endpoint)
    PushSubscription.upsert(user_id: owner[:id], endpoint: endpoint, p256dh_key: "p", auth_key: "a")
  end

  def replace(endpoint: new_endpoint)
    described_class.call(
      user_id: user[:id],
      replaces: old_endpoint,
      endpoint: endpoint,
      p256dh_key: "p-new",
      auth_key: "a-new",
      user_agent: "Mozilla/5.0"
    )
  end

  def endpoints_of(owner)
    DB[:push_subscriptions].where(user_id: owner[:id]).select_map(:endpoint)
  end

  it "puts the new subscription in the place of the old one" do
    register(user, old_endpoint)

    expect(replace.success?).to be true
    expect(endpoints_of(user)).to eq([new_endpoint])
  end

  it "can be asked again when its answer was lost" do
    register(user, old_endpoint)
    replace

    expect(replace.success?).to be true
    expect(endpoints_of(user)).to eq([new_endpoint])
  end

  it "keeps a subscription that kept its endpoint, with its new keys" do
    register(user, old_endpoint)

    expect(replace(endpoint: old_endpoint).success?).to be true
    expect(DB[:push_subscriptions].where(user_id: user[:id]).select_map(%i[endpoint p256dh_key])).to eq([[old_endpoint, "p-new"]])
  end

  it "doesn't sign up someone who uses a browser another user turned push on in" do
    other = TestFactories.user
    register(other, old_endpoint)

    result = replace

    expect(result.failure.code).to eq(:not_found)
    expect(endpoints_of(user)).to eq([])
    expect(endpoints_of(other)).to eq([old_endpoint])
  end

  it "rejects an empty endpoint" do
    register(user, old_endpoint)

    expect(replace(endpoint: "").failure?).to be true
    expect(endpoints_of(user)).to eq([old_endpoint])
  end
end
