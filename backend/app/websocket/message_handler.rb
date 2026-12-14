# frozen_string_literal: true

require "json"

module Websocket
  # Handles incoming WebSocket messages. Extracted from the App class to avoid
  # defining private methods on App from route files (which risks name collisions).
  module MessageHandler
    class << self
      def handle(connection, connection_id, user_id, raw_message)
        data = JSON.parse(raw_message, symbolize_names: true)
        type = data[:type]

        case type
        when "ping"
          # The browser-side keepalive only sends `ping` and reads the
          # `pong` reply; it never sends a `pong` of its own. So the
          # inbound ping is the liveness signal we use to keep this
          # connection out of the keepalive sweep — without bumping
          # last_pong_at here the server prunes every connection roughly
          # 90 s after it opens, which silently breaks broadcast routing
          # while the WebSocket itself stays open.
          if ConnectionManager.instance.update_last_pong(connection_id)
            connection.write({ type: "pong", gitSha: APP_CONFIG.git_sha }.to_json)
          else
            # A ping from a connection that is no longer registered means
            # the keepalive pruned it while the socket survived (frozen tab,
            # missed close). Ponging would let the client keep trusting a
            # connection that receives no broadcasts — close it instead so
            # the client reconnects and gets a fresh sync.
            close_connection(connection)
          end
        when "pull"
          manager = ConnectionManager.instance
          if data[:clientId]
            client_id = data[:clientId].to_s
            manager.set_client_id(connection_id, client_id)
            Sync::ClientVersion.record(client_id: client_id, user_id: user_id,
                                       protocol_version: manager.protocol_version_for(connection_id)
            )
          end
          PullDelivery.pull(
            manager, connection_id, data[:scope].to_s,
            cursor: data[:cursor],
            # evilution:equivalent: true is a singleton, so equal?(true) is == true
            verify: data[:verify] == true,
            # evilution:equivalent: true is a singleton, so equal?(true) is == true
            first_load: data[:firstLoad] == true,
            focus_event_id: data[:focusEventId],
            request_id: data[:requestId]
          )
        when "unfollow"
          manager = ConnectionManager.instance
          # Under the pull lock, so a poke's pull running now can't store
          # its cursor afterwards and follow the scope again
          manager.with_pull_lock(connection_id) { manager.unfollow(connection_id, data[:scope].to_s) }
        else
          connection.write({ type: "error", message: "Unknown message type" }.to_json)
        end
      rescue JSON::ParserError
        connection.write({ type: "error", message: "Invalid JSON" }.to_json)
      rescue StandardError => e
        # evilution:equivalent: a StandardError's to_s is its message
        APP_LOGGER.error { "[WebSocket] MessageHandler error: #{e.message}" }
        connection.write({ type: "error", message: "Internal error" }.to_json)
      end

      private

      def close_connection(connection)
        connection.close(Protocol::WebSocket::Error::GOING_AWAY, "not registered")
      rescue StandardError
        # Already gone, which is what closing it was for
      end
    end
  end
end
