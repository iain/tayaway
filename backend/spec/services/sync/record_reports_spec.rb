# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::RecordReports do
  let(:user) { TestFactories.user }
  let(:client_id) { SecureRandom.uuid }

  def record(reports, client: client_id, version: 3)
    described_class.call(user_id: user[:id], client_id: client, protocol_version: version, reports: reports)
  end

  def stored
    DB[:sync_client_reports].where(user_id: user[:id]).order(:id).all
  end

  def details_kept(details)
    record([{ "kind" => "stuck", "details" => details }])
    stored.last[:details].to_h
  end

  it "[SYNC-G-1102] stores each report with who sent it, from which client and protocol" do
    expect(record([{ "kind" => "replay", "details" => { "count" => 3 } }], version: 4)).to eq(Success(1))

    expect(stored.map { |row| row.slice(:user_id, :client_id, :kind, :protocol_version) })
      .to eq([{ user_id: user[:id], client_id: client_id, kind: "replay", protocol_version: 4 }])
  end

  it "stores every kind it knows" do
    kinds = %w[rejection apply_failure divergence stuck storage_lost replay queue unhandled]

    record(kinds.map { |kind| { "kind" => kind } })

    expect(stored.map { |row| row[:kind] }).to eq(kinds)
  end

  it "drops a kind it doesn't know, and anything that isn't a report" do
    not_reports = [{ "kind" => "anything" }, { "details" => {} }, "rejection", ["kind", "stuck"], nil]

    expect(record(not_reports)).to eq(Success(0))
    expect(stored).to eq([])
  end

  it "takes no reports at all" do
    expect([record(nil), record("rejection")]).to eq([Success(0), Success(0)])
  end

  it "stores at most 50 of a batch" do
    expect(record(Array.new(51) { { "kind" => "stuck" } })).to eq(Success(50))
  end

  it "keeps the first 50 of a batch" do
    record(Array.new(50) { { "kind" => "stuck" } } + [{ "kind" => "replay" }])

    expect(stored.map { |row| row[:kind] }.uniq).to eq(["stuck"])
  end

  it "[SYNC-G-1107] keeps every listed detail key, and only those" do
    keys = %w[status objectType method attempts count ms scopeKind messageType]

    kept = details_kept(keys.to_h { |key| [key, 1] }.merge("reason" => 1, "name" => 1))

    expect(kept.keys).to match_array(keys)
  end

  describe "[SYNC-G-1107] detail values" do
    {
      "a number" => 422,
      "a code" => "Az09_.:-",
      "a code of 40 characters" => "a" * 40
    }.each do |what, value|
      it "keeps #{what}" do
        expect(details_kept("status" => value)).to eq("status" => value)
      end
    end

    {
      "an empty string" => "",
      "a code of 41 characters" => "a" * 41,
      "words" => "my secret",
      "a second line" => "ok\nsecret",
      "a fraction" => 1.5,
      "a boolean" => true,
      "nothing" => nil,
      "an object" => { "name" => "x" },
      "a list" => [1]
    }.each do |what, value|
      it "drops #{what}" do
        expect(details_kept("status" => value)).to eq({})
      end
    end

    it "stores no details when they aren't an object" do
      expect([details_kept(nil), details_kept("status"), details_kept([1])]).to eq([{}, {}, {}])
    end
  end

  it "stores no client that isn't a UUID" do
    record([{ "kind" => "stuck" }], client: "client-1")
    record([{ "kind" => "stuck" }], client: 42)
    record([{ "kind" => "stuck" }], client: nil)

    expect(stored.map { |row| row[:client_id] }).to eq([nil, nil, nil])
  end
end
