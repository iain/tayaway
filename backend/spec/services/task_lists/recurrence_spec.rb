# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskLists::Recurrence do
  # The same cases the frontend's nextDue checks, so a task the app shows
  # coming back is the one the server creates
  cases = JSON.parse(File.read(File.expand_path("../../fixtures/task_recurrence.json", __dir__)))["cases"]

  cases.each do |example|
    it "brings it back: #{example["name"]}" do
      next_due = described_class.next_due(
        due: example["due"],
        rule: example["rule"],
        repeat_from: example["repeatFrom"],
        completed_on: Date.iso8601(example["completedOn"]),
        today: Date.iso8601(example["today"])
      )

      expect(next_due).to eq(example["next"])
    end
  end
end
