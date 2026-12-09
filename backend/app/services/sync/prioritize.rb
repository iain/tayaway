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

      # focus_event_id: the event a deep link points at, or nil; everything
      # under it comes first too, so its pages are whole (SYNC-S-016,
      # SYNC-G-205)
      def split(message, focus_event_id:)
        under_focus = under(message.fetch(:objects), focus_event_id)
        core, rest = message.fetch(:objects).partition do |object|
          CORE_TYPES.include?(object[:objectType]) || under_focus.include?(object[:id])
        end
        first = message.merge(objects: core, to: nil, complete: false, completeTypes: CORE_TYPES,
                              completeEventId: focus_event_id&.to_s
        )
        second = message.merge(objects: rest, reset: false, complete: true, completeTypes: nil)
        [first, second]
      end

      private

      # The ids of every object that refers to the event, or to an object
      # that does, however deep: a vote through its date range, an
      # expense's participants through the expense
      def under(objects, event_id)
        found = Set[event_id.to_s]
        loop do
          more = objects.reject { |object| found.include?(object[:id]) }
                        .select { |object| refers_to_any?(object, found) }
          break if more.empty?

          found.merge(more.map { |object| object[:id] })
        end
        found
      end

      def refers_to_any?(object, ids)
        object.any? { |key, value| key.end_with?("Id") && !value.nil? && ids.include?(value.to_s) }
      end
    end
  end
end
