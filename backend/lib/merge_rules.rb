# frozen_string_literal: true

# How concurrent changes to a synced type merge (SYNC-G-501, OQ-5). A small,
# named, open set (SYNC-G-510): adding a rule is a protocol change.
#
# - last_writer_wins: per field, in server order. Updates send only the
#   fields they change, so concurrent edits to different fields both
#   survive (SYNC-G-502); the losing value of the same field is reported
#   to its author (SYNC-G-504).
# - delete_wins: a deletion beats concurrent edits, which are rejected and
#   reported (SYNC-S-004).
#
# `groups` lists fields that must change together (a parent and a
# position), so a merge never splits them.
module MergeRules
  # evilution:equivalent: nothing mutates it
  NAMES = %i[last_writer_wins delete_wins].freeze
  # evilution:equivalent: nothing mutates it
  DEFAULT = { fields: :last_writer_wins, deletion: :delete_wins, groups: [] }.freeze

  class << self
    def validate!(rules)
      unknown = rules.values_at(:fields, :deletion).reject { |name| NAMES.include?(name) }
      # evilution:equivalent: inspect gives strings, and reject's array is fresh
      names = unknown.map(&:inspect)
      raise ArgumentError, "Unknown merge rule: #{names.join(', ')}" unless unknown.empty?

      rules
    end
  end
end
