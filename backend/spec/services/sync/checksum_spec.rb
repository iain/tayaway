# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Checksum do
  it "hashes each object's type, id and version, whatever their order" do
    a = { objectType: "taskList", id: "1", updatedAt: "2026-01-01T00:00:00.000Z", name: "A" }
    b = { objectType: "event", id: "2", updatedAt: "2026-01-02T00:00:00.000Z" }

    expect(described_class.of([a, b])).to eq(described_class.of([b, a]))
    expect(described_class.of([a, b])).to eq(
      Digest::SHA256.hexdigest("event:2:2026-01-02T00:00:00.000Z\ntaskList:1:2026-01-01T00:00:00.000Z")
    )
  end

  it "changes when a version changes" do
    a = { objectType: "taskList", id: "1", updatedAt: "2026-01-01T00:00:00.000Z" }

    expect(described_class.of([a])).not_to eq(described_class.of([a.merge(updatedAt: "2026-01-03T00:00:00.000Z")]))
  end
end
