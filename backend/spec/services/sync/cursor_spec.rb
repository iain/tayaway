# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Cursor do
  let(:epoch) { SecureRandom.uuid }

  it "round-trips its fields" do
    full_due_at = Time.at(1_800_000_000)
    token = described_class.encode(scope: "workspace:abc", epoch: epoch, seq: 42, full_due_at: full_due_at)

    expect(described_class.decode(token))
      .to eq(described_class::Fields.new(scope: "workspace:abc", epoch: epoch, seq: 42, full_due_at: full_due_at,
                                         policies: described_class.policy_digest
      )
            )
  end

  it "[SYNC-G-318] is an opaque string" do
    token = described_class.encode(scope: "workspace:abc", epoch: epoch, seq: 42, full_due_at: Time.now)

    expect(token).to match(/\A[A-Za-z0-9_-]+\z/)
  end

  it "decodes garbage to nil" do
    expect(described_class.decode("not-a-cursor")).to be_nil
    expect(described_class.decode(nil)).to be_nil
  end
end
