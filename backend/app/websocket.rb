# frozen_string_literal: true

require "async"

# Namespace for WebSocket-related classes, and what they share.
module Websocket
  # How long a whole message may take to send, even to a client that is
  # still reading. Well above what a slow connection needs: a client with
  # its tab open reconnects by itself when a pong takes over 5 seconds, and
  # its pong waits behind the message being sent.
  WRITE_TIMEOUT = 30

  # How long saying goodbye may take. Short, because a worker is killed 10
  # seconds after it is told to stop.
  CLOSE_TIMEOUT = 2

  class << self
    # Sends a message, or raises when it can't be sent
    def send_message(websocket, json, timeout: WRITE_TIMEOUT)
      dropping_after(timeout, websocket) do
        websocket.write(json)
        websocket.flush
      end
    end

    # Best-effort close with a close frame, which makes the client reconnect;
    # the peer may already be gone.
    def close_going_away(websocket, reason)
      dropping_after(CLOSE_TIMEOUT, websocket) do
        websocket.close(Protocol::WebSocket::Error::GOING_AWAY, reason)
      end
    rescue StandardError
      # Already gone, which is what closing it was for
    end

    # An error and where it happened, for the log
    def describe_error(error)
      "#{error.class}: #{error}\n#{error.backtrace&.first(5)&.join("\n")}"
    end

    private

    # Runs a block that writes to the websocket, and drops the connection if
    # that takes too long. The write then fails with an ordinary error, and
    # so does every other fiber waiting to read or write there.
    #
    # Not `with_timeout`: `close` swallows the error it raises, then waits
    # for the same blocked write again.
    def dropping_after(seconds, websocket)
      Sync do |task|
        watchdog = task.async do
          sleep(seconds)
          APP_LOGGER.warn { "[WebSocket] Dropping a connection that took over #{seconds}s to write to" }
          drop(websocket)
        end
        yield
      ensure
        watchdog&.stop
      end
    end

    # Ends the connection without writing to it. Shutting the socket down
    # wakes whoever is blocked on it (on Linux, only if it is a TCP socket),
    # and the request that owns the connection then closes it.
    #
    # Reaches into the framer, which doesn't expose its stream.
    def drop(websocket)
      websocket.framer.instance_variable_get(:@stream).io.shutdown
    rescue IOError, SystemCallError
      # Already gone
    end
  end
end
