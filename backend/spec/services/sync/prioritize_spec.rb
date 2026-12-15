# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Prioritize do
  let(:event_id) { SecureRandom.uuid }
  let(:objects) do
    [
      { id: "w", objectType: "workspace" },
      { id: "m", objectType: "member" },
      { id: "e", objectType: "event" },
      { id: "n", objectType: "notification" },
      { id: "t", objectType: "taskList" },
      { id: "a", objectType: "attendance", eventId: event_id },
      { id: "b", objectType: "attendance", eventId: SecureRandom.uuid }
    ]
  end
  let(:message) { { scope: "workspace:x", reset: true, to: "cursor", objects: objects }.freeze }

  def ids(part)
    part.fetch(:objects).map { |object| object[:id] }
  end

  describe "a split first load" do
    it "sends the core first, without the cursor, saying which types it completes" do
      first, = described_class.split(message, focus_event_id: nil)

      expect(first).to eq(scope: "workspace:x", reset: true, to: nil, complete: false,
                          completeTypes: %w[workspace member event notification], completeEventId: nil,
                          objects: objects.first(4)
      )
    end

    it "sends the rest second, with the cursor, as an addition that completes the scope" do
      _, second = described_class.split(message, focus_event_id: nil)

      expect(second).to eq(scope: "workspace:x", reset: false, to: "cursor", complete: true, completeTypes: nil,
                           objects: objects.last(3)
      )
    end

    it "leaves the scope's checksum to the second part, which completes what it covers" do
      verified = message.merge(checksum: "whole-scope")

      first, second = described_class.split(verified, focus_event_id: nil)

      expect([first.key?(:checksum), second[:checksum]]).to eq([false, "whole-scope"])
    end

    it "puts the children of the event a deep link points at first too" do
      first, second = described_class.split(message, focus_event_id: event_id)

      expect([ids(first), ids(second)]).to eq([%w[w m e n a], %w[t b]])
    end

    it "puts everything under that event first, however deep, and says the first part completes it" do
      under = [
        { id: "v", objectType: "vote", dateRangeId: "r", userId: "u" },
        { id: "r", objectType: "dateRange", eventId: event_id },
        { id: "p", objectType: "expenseParticipant", expenseId: "x", userId: "u" },
        { id: "x", objectType: "expense", eventId: event_id },
        { id: "o", objectType: "expenseParticipant", expenseId: "y", userId: "u" }
      ]
      first, second = described_class.split(message.merge(objects: objects + under), focus_event_id: event_id)

      expect([ids(first), ids(second)]).to eq([%w[w m e n a v r p x], %w[t b o]])
      expect(first[:completeEventId]).to eq(event_id)
    end

    it "puts nothing else first for a missing reference" do
      unset = objects + [{ id: "s", objectType: "settlement", eventId: event_id, previousSettlementId: nil }]

      expect(ids(described_class.split(message.merge(objects: unset), focus_event_id: nil).first)).to eq(%w[w m e n])
      expect(ids(described_class.split(message.merge(objects: unset), focus_event_id: "x").first)).to eq(%w[w m e n])
    end

    it "[SYNC-G-306] puts first what the deep-linked event's objects refer to, such as a guest going" do
      guests = objects + [
        { id: "g", objectType: "guest", workspaceId: "w" },
        { id: "o", objectType: "guest", workspaceId: "w" },
        { id: "ga", objectType: "attendance", eventId: event_id, guestId: "g" }
      ]

      first, second = described_class.split(message.merge(objects: guests), focus_event_id: event_id)

      expect([ids(first), ids(second)]).to eq([%w[w m e n a g ga], %w[t b o]])
    end

    it "[SYNC-G-306] puts first only what the deep-linked event's objects refer to, not what other fields hold" do
      noted = objects + [{ id: "na", objectType: "attendance", eventId: event_id, note: "t" }]

      first, second = described_class.split(message.merge(objects: noted), focus_event_id: event_id)

      expect([ids(first), ids(second)]).to eq([%w[w m e n a na], %w[t b]])
    end

    it "goes by references alone, not by any field that happens to hold the event's id" do
      noted = objects + [{ id: "s", objectType: "settlement", note: event_id }]

      expect(ids(described_class.split(message.merge(objects: noted), focus_event_id: event_id).first))
        .not_to include("s")
    end

    it "takes the focus as the client sends it, whatever its type" do
      numbered = message.merge(objects: [{ id: "a", objectType: "attendance", eventId: "7" }])

      first, = described_class.split(numbered, focus_event_id: 7)

      expect([ids(first), first[:completeEventId]]).to eq([["a"], "7"])
    end

    it "leaves the message it was given as it was" do
      original = message.dup
      described_class.split(original, focus_event_id: nil)

      expect(original).to eq(message)
    end

    it "names the core in client types" do
      expect(described_class::CORE_TYPES.map { |type| ObjectRegistry::BY_CLIENT_TYPE.fetch(type).client_type })
        .to eq(described_class::CORE_TYPES)
      expect(described_class::CORE_TYPES).to be_frozen
    end
  end

  it "marks a message sent whole as complete, leaving the original as it was" do
    original = message.dup

    expect(described_class.complete(original)).to eq(message.merge(complete: true))
    expect(original).to eq(message)
  end
end
