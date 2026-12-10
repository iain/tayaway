# frozen_string_literal: true

require "spec_helper"

# Some services re-announce a row whose data didn't change, so clients
# recompute its permissions (a predecessor settlement after a delete).
# Clients only hear about rows in the change log.
RSpec.describe Broadcaster do
  describe ".object_changed" do
    it "[SYNC-G-702] logs the row even when nothing in it changed" do
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
      workspace = TestFactories.workspace
      event = TestFactories.event(workspace: workspace, user: TestFactories.user)
      before = DB[:sync_changes].where(object_id: event[:id]).count

      described_class.object_changed("event", event[:id])

      expect(DB[:sync_changes].where(object_type: "event", object_id: event[:id]).count).to eq(before + 1)
    end

    it "ignores a type it doesn't know" do
      expect { described_class.object_changed("hologram", SecureRandom.uuid) }.not_to raise_error
    end
  end
end
