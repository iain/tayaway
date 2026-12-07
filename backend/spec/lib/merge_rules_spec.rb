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
      .to raise_error(ArgumentError, "Unknown merge rule: :guess")
  end

  it "[SYNC-G-510] checks the deletion rule too, and names every unknown rule" do
    expect { MergeRules.validate!(fields: :guess, deletion: :keep) }
      .to raise_error(ArgumentError, "Unknown merge rule: :guess, :keep")
  end

  it "refuses rules without a deletion rule" do
    expect { MergeRules.validate!(fields: :last_writer_wins) }
      .to raise_error(ArgumentError, "Unknown merge rule: nil")
  end

  it "passes known rules through" do
    rules = { fields: :last_writer_wins, deletion: :delete_wins, groups: [%i[a b]] }

    expect(MergeRules.validate!(rules)).to equal(rules)
  end

  it "[SYNC-G-510] knows two rules" do
    expect(MergeRules::NAMES).to eq(%i[last_writer_wins delete_wins])
  end

  it "[SYNC-G-502] merges fields by last writer and lets a deletion win, unless a type says otherwise" do
    expect(MergeRules::DEFAULT).to eq(fields: :last_writer_wins, deletion: :delete_wins, groups: [])
  end
end
