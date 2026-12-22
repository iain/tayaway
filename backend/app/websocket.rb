# frozen_string_literal: true

# Namespace for WebSocket-related classes, and what they share.
module Websocket
  class << self
    # Best-effort close with a close frame, which makes the client reconnect;
    # the peer may already be gone.
    def close_going_away(websocket, reason)
      websocket.close(Protocol::WebSocket::Error::GOING_AWAY, reason)
    rescue StandardError
      # Already gone, which is what closing it was for
    end

    # An error and where it happened, for the log
    def describe_error(error)
      "#{error.class}: #{error}\n#{error.backtrace&.first(5)&.join("\n")}"
    end
  end
end
