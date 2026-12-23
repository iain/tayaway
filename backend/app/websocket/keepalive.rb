# frozen_string_literal: true

require "async"

module Websocket
  # Background fiber that, on a fixed interval, closes the WebSockets whose
  # session has ended, pings the others, prunes any that have not responded
  # within the idle timeout and counts the sessions of the rest as active.
  #
  # Runs as an Async task on the worker's reactor — one keepalive fiber per
  # forked worker process — so the cooperative sleep yields cleanly to
  # request-handling fibers between ticks.
  module Keepalive
    PING_INTERVAL = 30 # seconds between pings
    IDLE_TIMEOUT  = 90 # seconds before a connection is pruned

    class << self
      def run(connections: ConnectionManager.instance)
        APP_LOGGER.info { "[Keepalive] Started (interval=#{PING_INTERVAL}s, idle_timeout=#{IDLE_TIMEOUT}s)" }
        loop do
          sleep(PING_INTERVAL)
          tick(connections)
        end
      end

      def tick(connections = ConnectionManager.instance)
        # First, because a ping can take until its deadline
        close_ended_sessions(connections)
        ping(connections)
        # Last, so devices that stopped responding are pruned and don't count
        touch_sessions(connections)
      end

      # evilution:equivalent: visibility only
      private

      def close_ended_sessions(connections)
        closed = connections.close_ended_sessions
        APP_LOGGER.info { "[Keepalive] Closed #{closed} connections of ended sessions" } if closed > 0
      rescue StandardError => e
        # evilution:equivalent: a StandardError's to_s is its message
        APP_LOGGER.error { "[Keepalive] Error checking sessions: #{e.message}" }
      end

      def touch_sessions(connections)
        connections.touch_sessions
      rescue StandardError => e
        # evilution:equivalent: a StandardError's to_s is its message
        APP_LOGGER.error { "[Keepalive] Error storing activity: #{e.message}" }
      end

      def ping(connections)
        pruned = connections.ping_all(idle_timeout: IDLE_TIMEOUT)
        APP_LOGGER.debug { "[Keepalive] Pruned #{pruned} stale connections" } if pruned > 0
      rescue StandardError => e
        # evilution:equivalent: a StandardError's to_s is its message
        APP_LOGGER.error { "[Keepalive] Error during ping: #{e.message}" }
      end
    end
  end
end
