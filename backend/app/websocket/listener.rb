# frozen_string_literal: true

require "async"

module Websocket
  # Background fiber that listens for the change log's pokes (pg_notify
  # 'sync_changes', one per scope a transaction touched) and hands them to
  # the SyncPoker, which brings the connections following that scope up to
  # date (doc/sync/protocol-redesign.md, section 2).
  #
  # Runs as an Async task on the worker's reactor — one listener fiber per
  # forked worker process. PG NOTIFY fans out to every backend listening on
  # the channel, so each worker subscribes independently and serves only
  # the WebSockets it owns. `DB.listen` borrows a connection from the main
  # pool, so lifecycle (and graceful cancellation) stays tied to the Sequel
  # pool instead of a side-channel `Sequel.connect`.
  module Listener
    # Pokes that arrive between the connection failing and the re-LISTEN are
    # lost; clients pull after a quiet minute, so the only cost of a longer
    # delay is latency for connected clients — keep it short.
    RETRY_DELAY = 1

    class << self
      def run(connections: ConnectionManager.instance)
        loop do
          listen_once(connections)
        rescue StandardError => e
          APP_LOGGER.error { "[Listener] Error: #{e.class}: #{e.message}\n#{e.backtrace&.first(5)&.join("\n")}" }
          APP_LOGGER.info { "[Listener] Retrying in #{RETRY_DELAY}s" }
          Async::Task.current.sleep(RETRY_DELAY)
        end
      end

      def route(_channel, payload, connections)
        SyncPoker.poke(payload, connections)
      end

      private

      def listen_once(connections)
        APP_LOGGER.info { "[Listener] Listening on #{SyncPoker::CHANNEL}" }
        DB.listen(SyncPoker::CHANNEL, loop: true) do |channel, _pid, payload|
          route(channel, payload, connections)
        end
      end
    end
  end
end
