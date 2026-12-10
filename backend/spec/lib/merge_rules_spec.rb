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

    it "[SYNC-G-510 property] #{entry.key} uses only rules every client past the protocol gate follows" do
      used = entry.merge_rules.values_at(:fields, :deletion)

      expect(used.map { |rule| MergeRules::SINCE_PROTOCOL.fetch(rule) }).to all(be <= ClientProtocol::MIN_SUPPORTED_VERSION)
    end
  end

  it "[SYNC-G-510] refuses a rule it doesn't know" do
    expect { MergeRules.validate!({ fields: :guess, deletion: :delete_wins }, minimum: 3) }
      .to raise_error(ArgumentError, "Unknown merge rule: :guess")
  end

  it "[SYNC-G-510] checks the deletion rule too, and names every unknown rule" do
    expect { MergeRules.validate!({ fields: :guess, deletion: :keep }, minimum: 3) }
      .to raise_error(ArgumentError, "Unknown merge rule: :guess, :keep")
  end

  it "refuses rules without a deletion rule" do
    expect { MergeRules.validate!({ fields: :last_writer_wins }, minimum: 3) }
      .to raise_error(ArgumentError, "Unknown merge rule: nil")
  end

  it "passes known rules through" do
    rules = { fields: :last_writer_wins, deletion: :delete_wins, groups: [%i[a b]] }

    expect(MergeRules.validate!(rules, minimum: 3)).to equal(rules)
  end

  it "[SYNC-G-510] knows two rules, which every supported client follows" do
    expect(MergeRules::SINCE_PROTOCOL).to eq(last_writer_wins: 3, delete_wins: 3)
    expect(MergeRules::NAMES).to eq(%i[last_writer_wins delete_wins])
  end

  # A client follows a rule from the protocol version that brought it; one
  # the gate still lets through but which is older can't merge by it
  MergeRules::NAMES.each do |rule|
    it "[SYNC-G-510 property] lets a type use #{rule} only once the protocol gate turns away every client older than it" do
      since = MergeRules::SINCE_PROTOCOL.fetch(rule)

      (0..(since + 1)).each do |minimum|
        validated = -> { MergeRules.validate!({ fields: rule, deletion: rule }, minimum: minimum) }
        if minimum >= since
          expect(validated.call).to eq(fields: rule, deletion: rule)
        else
          expect(&validated).to raise_error(ArgumentError, "Merge rule :#{rule} needs protocol #{since}; " \
                                                           "raise ClientProtocol::MIN_SUPPORTED_VERSION first"
          )
        end
      end
    end
  end

  it "[SYNC-G-510] names every rule too new for the oldest client the gate lets through" do
    stub_const("MergeRules::SINCE_PROTOCOL", { last_writer_wins: 3, delete_wins: 3, add_wins: 4, counter: 5 })

    expect { MergeRules.validate!({ fields: :add_wins, deletion: :counter }, minimum: 3) }
      .to raise_error(ArgumentError, "Merge rule :add_wins needs protocol 4, :counter needs protocol 5; " \
                                     "raise ClientProtocol::MIN_SUPPORTED_VERSION first"
      )
  end

  it "[SYNC-G-502] merges fields by last writer and lets a deletion win, unless a type says otherwise" do
    expect(MergeRules::DEFAULT).to eq(fields: :last_writer_wins, deletion: :delete_wins, groups: [])
  end
end
