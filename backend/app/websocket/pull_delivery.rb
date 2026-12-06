# frozen_string_literal: true

module Websocket
  # Runs a Sync::Pull for one connection and sends the answer: for a `pull`
  # message (with the client's cursor) and for a poke (with the cursor last
  # sent). Holding the connection's pull lock keeps the stored cursor equal
  # to the last one sent, so messages chain by from/to (SYNC-G-312).
  module PullDelivery
    STORED = Object.new.freeze

    class << self
      # first_load: the client holds nothing for this scope, so a full
      # answer is sent core first (Sync::Prioritize)
      def call(connections, connection_id, scope, cursor: STORED, verify: false, first_load: false,
               focus_event_id: nil)
        connections.follow(connection_id, scope) unless cursor.equal?(STORED)
        connections.with_pull_lock(connection_id) do
          # A poke that picked the connection before it unfollowed
          if connections.follows?(connection_id, scope)
            deliver(connections, connection_id, scope, cursor, verify, first_load && { focus: focus_event_id })
          end
        end
      end

      private

      # SYNC-G-1101: catch-up timings and sizes, per kind of scope
      def log_metrics(scope, message, poke, started)
        ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round
        APP_LOGGER.info do
          "[SyncMetrics] pull scope=#{scope.split(':').first} trigger=#{trigger_of(poke)} " \
            "reset=#{message[:reset]} objects=#{message[:objects].size} deleted=#{message[:deleted].size} ms=#{ms}"
        end
      end

      def trigger_of(poke)
        if poke
          "poke"
        else
          "client"
        end
      end

      def deliver(connections, connection_id, scope, cursor, verify, first_load)
        poke = cursor.equal?(STORED)
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        from = cursor
        from = connections.cursor_for(connection_id, scope) if poke
        result = Sync::Pull.call(scope: scope, cursor: from, user_id: connections.user_id_for(connection_id),
                                 client_id: connections.client_id_for(connection_id), verify: verify
        )
        if result.success?
          message = result.value!
          # A poke for changes this connection can't see, or already has
          if !poke || message[:to] != from
            parts = if message[:reset] && first_load
                      Sync::Prioritize.split(message, focus_event_id: first_load[:focus])
                    else
                      [Sync::Prioritize.complete(message)]
                    end
            parts.each { |part| connections.write_to(connection_id, part) }
            connections.set_cursor(connection_id, scope, message[:to])
            log_metrics(scope, message, poke, started)
          end
        else
          connections.unfollow(connection_id, scope)
          connections.write_to(connection_id, { type: "sync_error", scope: scope, message: result.failure.message })
        end
      end
    end
  end
end
