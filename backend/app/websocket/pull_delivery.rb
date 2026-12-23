# frozen_string_literal: true

require "async/semaphore"

module Websocket
  # Runs a Sync::Pull for one connection and sends the answer: for a `pull`
  # message (with the client's cursor) and for a poke (with the cursor last
  # sent). Holding the connection's pull lock keeps the stored cursor equal
  # to the last one sent, so messages chain by from/to (SYNC-G-312).
  module PullDelivery
    # How many pokes may query the database at once in this worker, to leave
    # connections in the pool for requests and for clients that ask. Only the
    # queries take a slot, never the sending: a client that stopped reading
    # would keep its slot until WRITE_TIMEOUT.
    POKE_QUERIES = 4
    @poke_queries = Async::Semaphore.new(POKE_QUERIES)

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

      def poke(connections, connection_id, scope)
        locked(connections, connection_id, scope) do
          cursor = connections.cursor_for(connection_id, scope)
          deliver(connections, connection_id, scope, # evilution:equivalent: nil is as false; focus needs a first load
                  cursor:, poke: true, verify: false, first_load: false, focus_event_id: nil, request_id: nil
          )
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

      def deliver(connections, connection_id, scope, cursor:, poke:, verify:, first_load:, focus_event_id:, request_id:)
        started = Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond)
        result = querying(poke) do
          Sync::Pull.call(scope: scope, cursor: cursor, user_id: connections.user_id_for(connection_id),
                          client_id: connections.client_id_for(connection_id), verify: verify,
                          now: Time.now
          )
        end
        if result.success?
          message = result.value!
          # A poke for changes this connection can't see, or already has
          # evilution:equivalent: cursors are strings or nil, and these are booleans
          if !poke || message.fetch(:to) != cursor
            send_parts(connections, connection_id, message, first_load, focus_event_id, request_id)
            connections.set_cursor(connection_id, scope, message.fetch(:to))
            elapsed = Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond) - started
            log_metrics(scope, message, cursor, poke, connections.protocol_version_for(connection_id), elapsed)
          end
        else
          connections.unfollow(connection_id, scope)
          connections.write_to(connection_id, { type: "sync_error", scope: scope, message: result.failure.message })
        end
      end

      def querying(poke, &)
        if poke
          @poke_queries.acquire(&)
        else
          yield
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
      def log_metrics(scope, message, cursor, poke, protocol, elapsed_ms)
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
        # evilution:equivalent: poke is true or false, so & and && agree
        lag = poke && !reset && convergence_lag_ms(scope, cursor, message.fetch(:to))
        if lag
          line += " lag_ms=#{lag}"
        end
        APP_LOGGER.info { "#{line} ms=#{elapsed_ms}" }
      end

      # A poke that sent something resumed a valid cursor, so both decode; the
      # range is empty only if compaction removed its entries meanwhile
      def convergence_lag_ms(scope, from, to)
        after = Sync::Cursor.decode(from).seq
        upto = Sync::Cursor.decode(to).seq
        # Only pokes have a lag
        oldest = querying(true) do
          Sync::ChangeLog.entries(scope: scope, after: after, to: upto).min(:changed_at)
        end
        if oldest
          ((Time.now - oldest) * 1000).round
        end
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
