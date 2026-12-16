# frozen_string_literal: true

require "spec_helper"

RSpec.describe PermissionAttacher do
  let(:workspace) { TestFactories.workspace }
  let(:owner) { TestFactories.user }
  let(:owner_membership) { WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: owner)[:id]) }
  let(:event_row) { TestFactories.event(workspace: workspace, user: owner) }
  let(:event) { Event.find(event_row[:id]) }
  let(:event_hash) { { id: event.id.to_s, objectType: "event", name: event.name } }

  describe ".call" do
    it "merges permissions from the policy for the given membership" do
      result = described_class.call(event_hash, raw_object: event, membership: owner_membership)

      expect(result[:permissions][:edit]).to eq({ allowed: true })
      expect(result[:permissions][:delete]).to eq({ allowed: true })
    end

    it "uses policy_context kwargs to influence permissions" do
      result = described_class.call(
        event_hash, raw_object: event, membership: owner_membership,
        policy_context: { has_expenses: true }
      )

      expect(result[:permissions][:delete]).to eq({ allowed: false, reason: "has_expenses" })
    end

    it "returns the original hash unchanged when membership is nil" do
      result = described_class.call(event_hash, raw_object: event, membership: nil)

      expect(result).not_to have_key(:permissions)
    end

    it "returns the original hash unchanged when objectType is not in the registry" do
      unknown_hash = { id: "1", objectType: "notAType" }
      result = described_class.call(unknown_hash, raw_object: nil, membership: owner_membership)

      expect(result).to eq(unknown_hash)
    end

    it "propagates unexpected policy errors so sync requests fail loudly" do
      allow(EventPolicy).to receive(:new).and_raise(NoMethodError, "boom")

      expect {
        described_class.call(event_hash, raw_object: event, membership: owner_membership)
      }.to raise_error(NoMethodError, "boom")
    end

    it "rescues NameError from an unloaded policy class, logs, and returns the hash unchanged" do
      allow(APP_LOGGER).to receive(:error)
      entry = ObjectRegistry::BY_CLIENT_TYPE["event"]
      allow(entry).to receive(:policy).and_return("NotARealPolicy")

      result = described_class.call(event_hash, raw_object: event, membership: owner_membership)

      expect(result).not_to have_key(:permissions)
      expect(APP_LOGGER).to have_received(:error)
    end
  end
end
