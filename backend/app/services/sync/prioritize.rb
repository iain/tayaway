# frozen_string_literal: true

module Sync
  # Initial sync in priority order (SYNC-G-204, OQ-11): a client loading a
  # scope from nothing gets its core first (the workspace, its members and
  # events, what most screens hang off), then the rest with the cursor.
  # Both parts come from one snapshot, so together they are one consistent
  # state; the first says which collections it completes, so screens can
  # tell "not loaded yet" from "empty" (SYNC-G-205, SYNC-G-206).
  module Prioritize
    CORE_TYPES = %w[workspace member event notification].freeze

    class << self
      def complete(message)
        message.merge(complete: true)
      end

      def split(message)
        core, rest = message[:objects].partition { |o| CORE_TYPES.include?(o[:objectType]) }
        first = message.merge(objects: core, to: nil, complete: false, completeTypes: core_client_types)
        second = message.merge(objects: rest, reset: false, complete: true, completeTypes: nil)
        [first, second]
      end

      private

      def core_client_types
        CORE_TYPES.filter_map { |key| ObjectRegistry::BY_KEY[key]&.client_type }
      end
    end
  end
end
