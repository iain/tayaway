# frozen_string_literal: true

module Sync
  # Initial sync in priority order (SYNC-G-204, OQ-11): a client loading a
  # scope from nothing gets its core first (the workspace, its members and
  # events, what most screens hang off), then the rest with the cursor.
  # Both parts come from one snapshot, so together they are one consistent
  # state; the first says which collections it completes, so screens can
  # tell "not loaded yet" from "empty" (SYNC-G-205, SYNC-G-206).
  module Prioritize
    # Client types, as objects name theirs
    CORE_TYPES = %w[workspace member event notification].freeze

    class << self
      def complete(message)
        message.merge(complete: true)
      end

      # focus_event_id: the event a deep link points at, or nil; its
      # children come first too (SYNC-S-016)
      def split(message, focus_event_id:)
        core, rest = message.fetch(:objects).partition do |object|
          # evilution:equivalent: every object names its type, and both operands are booleans
          CORE_TYPES.include?(object[:objectType]) || object[:eventId] == focus_event_id.to_s
        end
        first = message.merge(objects: core, to: nil, complete: false, completeTypes: CORE_TYPES)
        second = message.merge(objects: rest, reset: false, complete: true, completeTypes: nil)
        [first, second]
      end
    end
  end
end
