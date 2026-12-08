# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Checksum do
  vectors = JSON.parse(File.read(File.expand_path("../../fixtures/sync_checksum.json", __dir__)))

  vectors.fetch("cases").each do |vector|
    it "[SYNC-G-313] hashes #{vector.fetch('name')} as the client does" do
      expected = Digest::SHA256.hexdigest(vector.fetch("lines").sort.join("\n"))

      expect(described_class.of(vector.fetch("objects"))).to eq(expected)
    end
  end

  it "[SYNC-G-313] hashes an object's content, so a copy of the same version that differs is caught" do
    list = { objectType: "taskList", id: "1", updatedAt: "2026-01-01T00:00:00.000Z", name: "Groceries" }

    expect(described_class.of([list])).not_to eq(described_class.of([list.merge(name: "Groceries (corrupted)")]))
  end

  it "leaves the objects it is given as they were" do
    objects = [{ objectType: "taskList", id: "a1", name: "Groceries" }]

    described_class.of(objects)

    expect(objects).to eq([{ objectType: "taskList", id: "a1", name: "Groceries" }])
  end

  it "keeps its steps private" do
    expect(described_class).not_to respond_to(:canonical)
    expect(Sync::Checksum::JavaScriptNumber).not_to respond_to(:float)
  end

  it "hashes the objects whatever their order" do
    a = { objectType: "taskList", id: "1", name: "A" }
    b = { objectType: "event", id: "2", name: "B" }

    expect(described_class.of([a, b])).to eq(described_class.of([b, a]))
  end

  it "hashes values as the client receives them in JSON" do
    time = Time.utc(2026, 1, 1, 12, 30)
    serialized = { objectType: "event", id: "1", startsAt: time, amount: BigDecimal("12.50") }

    expect(described_class.of([serialized])).to eq(described_class.of([JSON.parse(serialized.to_json)]))
  end
end
