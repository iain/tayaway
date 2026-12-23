# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Cursor do
  let(:epoch) { SecureRandom.uuid }
  let(:digest) { described_class::POLICY_DIGEST }

  def token_of(payload)
    Base64.urlsafe_encode64(payload.to_json, padding: false)
  end

  it "round-trips its fields" do
    fields = { scope: "workspace:abc", epoch: epoch, seq: 42, full_at: Time.at(1_799_913_600, 123_456),
               full_due_at: Time.at(1_800_000_000) }

    expect(described_class.decode(described_class.encode(**fields)))
      .to eq(described_class::Fields.new(**fields, policies: digest))
  end

  # Clients store cursors across deploys, so the format is stored data
  it "encodes version 3 as unpadded URL-safe Base64 of a JSON array" do
    token = described_class.encode(scope: "workspace:abc", epoch: epoch, seq: 42,
                                   full_at: Time.at(1_799_913_600, 123_456), full_due_at: Time.at(1_800_000_005)
    )

    expect(token).to eq(token_of([3, "workspace:abc", epoch, 42, 1_799_913_600_123_456, 1_800_000_005, digest]))
  end

  # Without the time of the last full sync, it counts as before any reset
  it "decodes version 2" do
    fields = described_class.decode(token_of([2, "workspace:abc", epoch, 42, 1_800_000_005, digest]))

    expect(fields).to eq(described_class::Fields.new(scope: "workspace:abc", epoch: epoch, seq: 42, full_at: Time.at(0),
                                                     full_due_at: Time.at(1_800_000_005), policies: digest
    )
                        )
  end

  it "[SYNC-G-318] is an opaque string" do
    token = described_class.encode(scope: "workspace:abc", epoch: epoch, seq: 42, full_at: Time.now, full_due_at: Time.now)

    expect(token).to match(/\A[A-Za-z0-9_-]+\z/)
  end

  it "keeps whatever policy digest the cursor carries" do
    fields = described_class.decode(token_of([3, "user:u", epoch, 1, 4, 5, "old-digest"]))

    expect(fields.policies).to eq("old-digest")
  end

  describe "decoding anything else" do
    {
      "an earlier version" => [1, "user:u", "e", 1, 5, "d"],
      "a later version" => [4, "user:u", "e", 1, 4, 5, "d"],
      "a scope that is no string" => [3, 7, "e", 1, 4, 5, "d"],
      "an epoch that is no string" => [3, "user:u", 7, 1, 4, 5, "d"],
      "a position that is no integer" => [3, "user:u", "e", "1", 4, 5, "d"],
      "a fractional position" => [3, "user:u", "e", 1.5, 4, 5, "d"],
      "a full sync time that is no integer" => [3, "user:u", "e", 1, "4", 5, "d"],
      "a due time that is no integer" => [3, "user:u", "e", 1, 4, "5", "d"],
      "a field short" => [3, "user:u", "e", 1, 4, 5],
      "a field over" => [3, "user:u", "e", 1, 4, 5, "d", "x"],
      "version 2 with a scope that is no string" => [2, 7, "e", 1, 5, "d"],
      "version 2 with an epoch that is no string" => [2, "user:u", 7, 1, 5, "d"],
      "version 2 with a position that is no integer" => [2, "user:u", "e", "1", 5, "d"],
      "version 2 with a due time that is no integer" => [2, "user:u", "e", 1, "5", "d"],
      "version 2 with a field short" => [2, "user:u", "e", 1, 5],
      "version 2 with a field over" => [2, "user:u", "e", 1, 5, "d", "x"],
      "an object" => { "version" => 3 }
    }.each do |what, payload|
      it "gives nil for #{what}" do
        expect(described_class.decode(token_of(payload))).to be_nil
      end
    end

    it "gives nil for Base64 that isn't JSON" do
      expect(described_class.decode(Base64.urlsafe_encode64("not json", padding: false))).to be_nil
    end

    it "gives nil for something that isn't Base64" do
      expect(described_class.decode("not a cursor!")).to be_nil
    end

    it "gives nil for no cursor or one that isn't a string" do
      expect([described_class.decode(nil), described_class.decode(42)]).to eq([nil, nil])
    end
  end

  describe "the policy digest" do
    it "is the start of the SHA-256 of the files' contents, in order" do
      Dir.mktmpdir do |dir|
        a = File.join(dir, "a.rb")
        b = File.join(dir, "b.rb")
        File.write(a, "a")
        File.write(b, "b")

        expect([described_class.digest_of([a, b]), described_class.digest_of([b, a])])
          .to eq(%w[fb8e20fc2e4c3f24 970f519c2cadbcef])
      end
    end

    it "[SYNC-G-702] covers every permission policy" do
      policies = Dir[File.expand_path("../../../app/policies/**/*.rb", __dir__)]

      expect(policies.size).to be > 10
      expect(digest).to eq(described_class.digest_of(policies))
    end
  end
end
