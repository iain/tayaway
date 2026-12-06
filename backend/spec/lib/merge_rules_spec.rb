# frozen_string_literal: true

require "spec_helper"

# SYNC-G-501, SYNC-G-510: every synced type declares how concurrent changes
# merge, by name from a small fixed set; the engine never guesses.
RSpec.describe "[SYNC-G-501] merge rules" do
  ObjectRegistry::TYPES.each do |entry|
    it "[SYNC-G-501 property] #{entry.key} declares its merge rules by name" do
      rules = entry.merge_rules

      expect(MergeRules::NAMES).to include(rules.fetch(:fields))
      expect(MergeRules::NAMES).to include(rules.fetch(:deletion))
      expect(Array(rules[:groups])).to all(all(be_a(Symbol)))
    end
  end

  it "[SYNC-G-510] refuses a rule it doesn't know" do
    expect { MergeRules.validate!(fields: :guess, deletion: :delete_wins) }
      .to raise_error(ArgumentError, /guess/)
  end
end
