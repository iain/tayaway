# frozen_string_literal: true

module Sync
  # Initial sync in priority order (SYNC-G-204, OQ-11): a client loading a
  # scope from nothing gets its core first (the workspace, its members and
  # events, what most screens hang off), then the rest with the cursor.
  # Both parts come from one snapshot, so together they are one consistent
  # state; the first says which collections it completes, so screens can
  # tell "not loaded yet" from "empty" (SYNC-G-205, SYNC-G-206).
  module Prioritize
    # Client types, as objects name theirs; the registry says which are core
    CORE_TYPES = ObjectRegistry::CORE_CLIENT_TYPES

    class << self
      def complete(message)
        message.merge(complete: true)
      end

      # focus_event_id: the event a deep link points at, or nil; everything
      # under it comes first too, so its pages are whole (SYNC-S-016,
      # SYNC-G-205)
      def split(message, focus_event_id:)
        focus = focus_event_id&.to_s
        under_focus = if focus.nil?
                        Set.new
                      else
                        with_referenced(message.fetch(:objects), under(message.fetch(:objects), focus))
                      end
        core, rest = message.fetch(:objects).partition { |object| first?(object, under_focus) }
        # The checksum covers the whole scope, which only the second part completes
        first = message.except(:checksum).merge(objects: core, to: nil, complete: false, completeTypes: CORE_TYPES,
                                                completeEventId: focus
        )
        second = message.merge(objects: rest, reset: false, complete: true, completeTypes: nil)
        [first, second]
      end

      # evilution:equivalent: nothing calls these from outside
      private

      def first?(object, under_focus)
        # evilution:equivalent: every serialized object has its type and id, so fetch finds the same
        if CORE_TYPES.include?(object[:objectType])
          true
        else
          # evilution:equivalent: every serialized object has its type and id, so fetch finds the same
          under_focus.include?(object[:id])
        end
      end

      # The ids of every object that refers to the event, or to an object
      # that does, however deep: a vote through its date range, an
      # expense's participants through the expense
      def under(objects, event_id)
        found = Set[event_id]
        loop do
          # evilution:equivalent: every object has an id, so fetch finds the same, and filter is select
          more = objects.reject { |object| found.include?(object[:id]) }
                        .select { |object| refers_to_any?(object, found) }
          break if more.empty?

          # evilution:equivalent: ids are strings, so flat_map and fetch find the same, and more isn't read again
          found.merge(more.map { |object| object[:id] })
        end
        found
      end

      # The ids plus those the objects with them refer to, so the event's
      # pages never show an object without one it needs, such as a going
      # guest's name (SYNC-G-306)
      def with_referenced(objects, ids)
        # evilution:equivalent: every serialized object has its id, so fetch finds the same, and filter is select
        referenced = objects.select { |object| ids.include?(object[:id]) }.flat_map do |object|
          # evilution:equivalent: filter is select
          object.select { |key, _value| key.end_with?("Id") }.values
        end
        # An unset reference adds nil, which no object's id matches
        # evilution:equivalent: *Id fields hold one id each, so flatten finds the same; the lists in *Ids fields name children, already in ids
        ids | referenced
      end

      # Ids and the references to them are strings, so an unset reference
      # (nil) refers to nothing
      def refers_to_any?(object, ids)
        object.any? do |key, value|
          if key.end_with?("Id")
            ids.include?(value)
          else
            # evilution:equivalent: any? reads nil as false
            false
          end
        end
      end
    end
  end
end
