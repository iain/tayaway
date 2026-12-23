# frozen_string_literal: true

module Websocket
  # Runs a Sync::Pull for one connection and sends the answer: for a `pull`
  # message (with the client's cursor) and for a poke (with the cursor last
  # sent). Holding the connection's pull lock keeps the stored cursor equal
  # to the last one sent, so messages chain by from/to (SYNC-G-312).
  module PullDelivery
    class << self
      # first_load: the client holds nothing for this scope, so a full
      # answer is sent core first (Sync::Prioritize)
      # request_id: the client's name for this pull, given back on the
      # message that completes its answer, so the client knows when it has
      # caught up as of asking (SYNC-G-1009)
      def pull(connections, connection_id, scope, cursor:, verify:, first_load:, focus_event_id:, request_id:)
        connections.follow(connection_id, scope)
        locked(connections, connection_id, scope) do
          # evilution:equivalent: poke: nil is as false
          deliver(connections, connection_id, scope, cursor: cursor, poke: false, verify: verify,
                                                     first_load: first_load, focus_event_id: focus_event_id,
                                                     request_id: request_id
          )
        end
      end

      # turns: says when this poke may query the database (PokeTurns).
      # Yields right before it does. The turn ends before sending, which can take until WRITE_TIMEOUT.
      # Neither the turn nor the pull lock is held while waiting for the
      # other, so a busy connection doesn't hold up the turns, and a client
      # that asks doesn't wait for them.
      def poke(connections, connection_id, scope, turns, &before_read)
        until poke_in_turn(connections, connection_id, scope, turns, before_read)
          # The pull it waits for may have read before this poke's change
          connections.with_pull_lock(connection_id) { nil }
        end
      end

      # evilution:equivalent: visibility only
      private

      # A poke can pick the connection before it unfollowed
      def locked(connections, connection_id, scope)
        connections.with_pull_lock(connection_id) do
          yield if connections.follows?(connection_id, scope)
        end
      end

      # Returns false when another pull is running on the connection
      def poke_in_turn(connections, connection_id, scope, turns, before_read)
        in_turn(turns) do |end_turn|
          connections.try_pull_lock?(connection_id) do
            if connections.follows?(connection_id, scope)
              cursor = connections.cursor_for(connection_id, scope)
              before_read&.call
              deliver(connections, connection_id, scope, # evilution:equivalent: nil is as false; focus needs a first load
                      cursor:, poke: true, verify: false, first_load: false, focus_event_id: nil, request_id: nil, &end_turn
              )
            end
          end
        end
      end

      # Yields a proc that ends the turn early
      def in_turn(turns)
        turns.acquire
        mine = true
        end_turn = proc do
          mine = false
          turns.release
        end
        yield(end_turn)
      ensure
        turns.release if mine
      end

      # Yields once it is done with the database, before it sends anything
      def deliver(connections, connection_id, scope, cursor:, poke:, verify:, first_load:, focus_event_id:, request_id:)
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond)
        result = Sync::Pull.call(scope: scope, cursor: cursor, user_id: connections.user_id_for(connection_id),
                                 client_id: connections.client_id_for(connection_id), verify: verify,
                                 now: Time.now
        )
        oldest = oldest_change(scope, cursor, result) if poke
        yield if block_given?
        if result.success?
          message = result.value!
          # A poke for changes this connection can't see, or already has
          # evilution:equivalent: cursors are strings or nil, and these are booleans
          if !poke || message.fetch(:to) != cursor
            send_parts(connections, connection_id, message, first_load, focus_event_id, request_id)
            connections.set_cursor(connection_id, scope, message.fetch(:to))
            elapsed = Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond) - started
            log_metrics(scope, message, oldest, poke, connections.protocol_version_for(connection_id), elapsed)
          end
        else
          connections.unfollow(connection_id, scope)
          connections.write_to(connection_id, { type: "sync_error", scope: scope, message: result.failure.message })
        end
      end

      def send_parts(connections, connection_id, message, first_load, focus_event_id, request_id)
        # evilution:equivalent: & and && agree on booleans
        parts = if message.fetch(:reset) && first_load
                  Sync::Prioritize.split(message, focus_event_id: focus_event_id)
                else
                  [Sync::Prioritize.complete(message)]
                end
        if request_id
          # evilution:equivalent: the part is replaced by its copy, so changing it in place does the same
          parts[-1] = parts.last.merge(requestId: request_id)
        end
        # evilution:equivalent: the block's value is unused, so map does the same
        parts.each do |part|
          connections.write_to(connection_id, part)
        end
      end

      # SYNC-G-1101: catch-up timings and sizes, per kind of scope and
      # protocol; why a reset was needed; and for a poke, how long its
      # oldest change took from the database to this client
      def log_metrics(scope, message, oldest, poke, protocol, elapsed_ms)
        reset = message.fetch(:reset)
        # evilution:equivalent: length is size for an array
        objects = message.fetch(:objects).size
        # evilution:equivalent: length is size for an array
        deleted = message.fetch(:deleted).size
        line = "[SyncMetrics] pull scope=#{Sync::Scope.kind(scope)} protocol=#{protocol} " \
               "trigger=#{trigger_of(poke)} reset=#{reset}"
        if reset
          line += " cause=#{message.fetch(:resetCause)}"
        end
        line += " objects=#{objects} deleted=#{deleted}"
        if oldest
          line += " lag_ms=#{((Time.now - oldest) * 1000).round}"
        end
        APP_LOGGER.info { "#{line} ms=#{elapsed_ms}" }
      end

      # When the oldest change a poke sends was made; nil for a reset. A poke
      # that sends something else resumed a valid cursor, so both decode; the
      # range is empty only if compaction removed its entries meanwhile.
      # Only for the log, so a failure must not keep the answer from being sent.
      def oldest_change(scope, cursor, result)
        message = result.value_or(nil)
        if message && !message.fetch(:reset) && message.fetch(:to) != cursor
          after = Sync::Cursor.decode(cursor).seq
          upto = Sync::Cursor.decode(message.fetch(:to)).seq
          Sync::ChangeLog.entries(scope: scope, after: after, to: upto).min(:changed_at)
        end
      rescue Sequel::Error => e
        APP_LOGGER.error { "[PullDelivery] Can't read the lag of #{scope}: #{e.class}: #{e.message}" }
        nil
      end

      def trigger_of(poke)
        if poke
          "poke"
        else
          "client"
        end
      end
    end
  end
end
