# frozen_string_literal: true

require "async"
require "async/barrier"

module Websocket
  # Turns the change log's content-free pokes (pg_notify 'sync_changes'
  # with the scope as payload) into pulls for the connections following
  # that scope. Pokes for one scope within DEBOUNCE are delivered once.
  module SyncPoker
    CHANNEL = "sync_changes"
    DEBOUNCE = 0.05

    # Scopes poked within the current debounce
    @pending = Set.new

    class << self
      def poke(scope, connections)
        if @pending.add?(scope)
          Async do
            sleep(DEBOUNCE)
            @pending.delete(scope)
            deliver(scope, connections)
          end
        end
      end

      # Each connection gets its own fiber, so one that stopped reading
      # doesn't keep the others waiting. PullDelivery limits how many of them
      # query the database at once.
      def deliver(scope, connections)
        Sync do
          barrier = Async::Barrier.new
          # evilution:equivalent: each connection pulls on its own, in any order
          connections.pullers_for(scope).each do |connection_id|
            barrier.async { deliver_to(connections, connection_id, scope) }
          end
          barrier.wait
        end
      end

      private

      # One connection's failed pull must not keep the others from theirs
      def deliver_to(connections, connection_id, scope)
        PullDelivery.poke(connections, connection_id, scope)
      rescue StandardError => e
        APP_LOGGER.error { "[SyncPoker] Pull failed for #{scope}: #{e.class}: #{e.message}" }
      end
    end
  end
end
