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
#
# Each rule names the protocol version whose clients first merge by it. A
# client older than that, which the gate still let through, would guess, so
# no type may use a rule until ClientProtocol::MIN_SUPPORTED_VERSION has
# reached it: the gate turns those clients away (SYNC-G-802).
module MergeRules
  # evilution:equivalent: nothing mutates it
  SINCE_PROTOCOL = { last_writer_wins: 3, delete_wins: 3 }.freeze
  # evilution:equivalent: nothing mutates it
  NAMES = SINCE_PROTOCOL.keys.freeze
  # evilution:equivalent: nothing mutates it
  DEFAULT = { fields: :last_writer_wins, deletion: :delete_wins, groups: [] }.freeze

  class << self
    # minimum: the oldest protocol version the gate lets through
    def validate!(rules, minimum:)
      used = rules.values_at(:fields, :deletion)
      unknown = used.reject { |name| SINCE_PROTOCOL.key?(name) }
      # evilution:equivalent: inspect gives strings, and reject's array is fresh
      names = unknown.map(&:inspect)
      raise ArgumentError, "Unknown merge rule: #{names.join(', ')}" unless unknown.empty?

      too_new = used.uniq.reject { |name| SINCE_PROTOCOL.fetch(name) <= minimum }
      unless too_new.empty?
        # evilution:equivalent: each name gives one String, and reject's array is fresh
        needs = too_new.map { |name| "#{name.inspect} needs protocol #{SINCE_PROTOCOL.fetch(name)}" }
        raise ArgumentError, "Merge rule #{needs.join(', ')}; raise ClientProtocol::MIN_SUPPORTED_VERSION first"
      end

      rules
    end
  end
end
