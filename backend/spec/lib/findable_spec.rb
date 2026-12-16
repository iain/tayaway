# frozen_string_literal: true

require "spec_helper"

RSpec.describe Findable do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }

  # Use Event as a representative model that includes Findable.
  describe "Event.find_result" do
    let(:event_row) { TestFactories.event(workspace: workspace, user: user) }

    it "returns Success when the record exists" do
      event_row # create the record
      result = Event.find_result(event_row[:id])

      expect(result.success?).to be true
      expect(result.value!).to be_a(Event)
      expect(result.value!.id.to_s).to eq(event_row[:id])
    end

    it "returns Failure with not_found status when the record does not exist" do
      id = SecureRandom.uuid
      result = Event.find_result(id)

      expect(result.failure?).to be true
      expect(result.failure.http_status).to eq(404)
      expect(result.failure.message).to eq("Event not found")
    end

    it "returns Failure with gone status when the change log records its deletion" do
      id = SecureRandom.uuid
      DB[:sync_changes].insert(scope: "workspace:#{workspace[:id]}", seq: 999_999, object_type: "event", object_id: id, op: "delete")

      result = Event.find_result(id)

      expect(result.failure?).to be true
      expect(result.failure.http_status).to eq(410)
      expect(result.failure.message).to eq("Event not found")
    end
  end

  # Test multi-word class names to verify correct object_type and label derivation.
  describe "SettlementTransfer.find_result" do
    # SettlementTransfer → object_type "settlement_transfer", label "Settlement transfer"
    it "uses snake_case object_type for the change-log lookup" do
      id = SecureRandom.uuid
      DB[:sync_changes].insert(scope: "workspace:#{workspace[:id]}", seq: 999_999, object_type: "settlement_transfer", object_id: id, op: "delete")

      result = SettlementTransfer.find_result(id)

      expect(result.failure?).to be true
      expect(result.failure.http_status).to eq(410)
      expect(result.failure.message).to eq("Settlement transfer not found")
    end

    it "uses downcased multi-word label in not_found message" do
      result = SettlementTransfer.find_result(SecureRandom.uuid)

      expect(result.failure?).to be true
      expect(result.failure.http_status).to eq(404)
      expect(result.failure.message).to eq("Settlement transfer not found")
    end
  end

  describe "which deletion makes it gone" do
    let(:id) { SecureRandom.uuid }

    def log(object_type: "event", object_id: id, operation: "delete")
      DB[:sync_changes].insert(scope: "workspace:#{workspace[:id]}", seq: (DB[:sync_changes].max(:seq) || 0) + 1,
                               object_type: object_type, object_id: object_id, op: operation
      )
    end

    it "is found for an id given as a UUID" do
      log

      expect(Event.find_result(UUID.new(id)).failure.http_status).to eq(410)
    end

    it "is not another object's deletion" do
      log(object_id: SecureRandom.uuid)

      expect(Event.find_result(id).failure.http_status).to eq(404)
    end

    it "is not the deletion of another type's object with the same id" do
      log(object_type: "task_list")

      expect(Event.find_result(id).failure.http_status).to eq(404)
    end

    it "is not another change to the object" do
      log(operation: "upsert")

      expect(Event.find_result(id).failure.http_status).to eq(404)
    end
  end

  it "names a class of three or more words by each of them" do
    model = Class.new do
      class << self
        include Findable

        def name = "ChoreRosterReminder"
        def find(_id) = nil
      end
    end
    id = SecureRandom.uuid
    DB[:sync_changes].insert(scope: "workspace:#{workspace[:id]}", seq: 1, object_type: "chore_roster_reminder", object_id: id, op: "delete")

    expect(model.find_result(id).failure).to have_attributes(http_status: 410, message: "Chore roster reminder not found")
  end

  it "keeps its naming to itself" do
    expect(%i[name_words deleted_item_object_type deleted_item_label].select { |name| Event.respond_to?(name) }).to eq([])
  end
end
