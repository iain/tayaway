# frozen_string_literal: true

require "async"
require "async/barrier"
require "json"
require "singleton"

module Websocket
  # Registry of this worker's WebSocket connections: who they belong to,
  # which sync scopes each follows and the cursor last sent for each
  # (Websocket::PullDelivery, Websocket::SyncPoker), keepalive, and closing
  # a revoked session's connections.
  #
  # Each falcon-host worker is a forked process with one reactor and one
  # thread, so this singleton is only ever touched by fibers cooperatively
  # scheduled on that single thread — fiber boundaries already serialise
  # access. The mutex is kept as a cheap defensive guard (uncontended
  # futex, near-zero cost) in case anything ever sneaks a real OS thread
  # in here.
  class ConnectionManager
    # evilution:equivalent: a reloaded class keeps the modules it included
    include Singleton

    def initialize
      @mutex = Mutex.new
      @connections = {}
    end

    def register(websocket, user_id, session_id, protocol_version:)
      connection = Connection.new(
        id: SecureRandom.uuid, websocket: websocket, user_id: user_id.to_s,
        session_id: session_id, protocol_version: protocol_version
      )
      total = @mutex.synchronize do
        @connections[connection.id] = connection
        @connections.size
      end
      APP_LOGGER.info { "[ConnectionManager] User #{connection.user_id} connected (conn: #{connection.id}, total: #{total})" }
      # SYNC-G-1101: reconnect rates, per protocol
      APP_LOGGER.info { "[SyncMetrics] connect protocol=#{protocol_version} total=#{total}" }
      connection.id
    end

    def unregister(connection_id)
      connection, total = @mutex.synchronize do
        removed = @connections.delete(connection_id)
        # evilution:equivalent: a Hash's length is its size
        [removed, @connections.size]
      end
      if connection
        APP_LOGGER.info { "[ConnectionManager] User #{connection.user_id} disconnected (conn: #{connection_id}, total: #{total})" }
      end
    end

    # Returns true when the connection is registered (and freshens its
    # liveness timestamp), false when it is unknown — e.g. already pruned.
    def update_last_pong(connection_id)
      @mutex.synchronize do
        connection = @connections[connection_id]
        if connection
          connection.last_pong_at = Time.now
          true
        else
          false
        end
      end
    end

    # Ping all connections and prune those that have not responded within
    # the idle timeout. Pruning closes the websocket as well as
    # unregistering it: unregistering alone leaves a live socket that is
    # subscribed to nothing, so a client whose tab was merely frozen would
    # keep pinging a connection that never syncs again. Closing makes the
    # client's onclose fire and triggers a reconnect. Returns the number of
    # connections pruned.
    def ping_all(idle_timeout:)
      deadline = Time.now - idle_timeout
      stale, fresh = @mutex.synchronize { @connections.values }.partition { |c| c.last_pong_at < deadline }
      # First, because a ping can take until its deadline
      prune(stale)

      unreachable = []
      fan_out(fresh) do |connection|
        Websocket.send_message(connection.websocket, { type: "ping" }.to_json)
      rescue StandardError => e
        APP_LOGGER.error { "[ConnectionManager] Error pinging conn #{connection.id}: #{Websocket.describe_error(e)}" }
        unreachable << connection
      end
      prune(unreachable)

      stale.size + unreachable.size
    end

    # The cursor last sent to a pulling connection for a scope, or nil.
    def cursor_for(connection_id, scope)
      @mutex.synchronize { @connections[connection_id]&.cursors&.[](scope) }
    end

    def set_cursor(connection_id, scope, cursor)
      @mutex.synchronize { @connections[connection_id]&.cursors&.[]=(scope, cursor) }
    end

    # Follows a scope before its first answer exists, so a poke during that
    # pull waits for it (on the pull lock) instead of skipping it.
    def follow(connection_id, scope)
      @mutex.synchronize do
        connection = @connections[connection_id]
        if connection && !connection.cursors.key?(scope)
          connection.cursors[scope] = nil
        end
      end
    end

    def follows?(connection_id, scope)
      # evilution:equivalent: key? gives true, false or (unknown connection) nil, so | is ||
      @mutex.synchronize { @connections[connection_id]&.cursors&.key?(scope) || false }
    end

    def unfollow(connection_id, scope)
      @mutex.synchronize { @connections[connection_id]&.cursors&.delete(scope) }
    end

    # Connections following a scope by cursor, for SyncPoker.
    def pullers_for(scope)
      following = @mutex.synchronize do
        # evilution:equivalent: filter is select
        @connections.values.select { |c| c.cursors.key?(scope) }
      end
      # evilution:equivalent: following is a fresh array of connections, so map! and flat_map are map
      following.map(&:id)
    end

    # The sync client a connection pulls for, to tell it which of that
    # client's mutations each message includes
    def set_client_id(connection_id, client_id)
      @mutex.synchronize do
        connection = @connections[connection_id]
        if connection
          connection.client_id = client_id
        end
      end
    end

    def client_id_for(connection_id)
      @mutex.synchronize { @connections[connection_id]&.client_id }
    end

    def user_id_for(connection_id)
      @mutex.synchronize { @connections[connection_id]&.user_id }
    end

    def protocol_version_for(connection_id)
      @mutex.synchronize { @connections[connection_id]&.protocol_version }
    end

    # Pulls on one connection run one at a time, so the cursor it holds is
    # always the one last sent.
    def with_pull_lock(connection_id, &)
      @mutex.synchronize { @connections[connection_id] }&.pull_lock&.synchronize(&)
    end

    # Runs the block with the pull lock and returns true, or returns false
    # when another pull holds it. A connection that is gone counts as done.
    def try_pull_lock?(connection_id)
      lock = @mutex.synchronize { @connections[connection_id] }&.pull_lock
      if lock.nil?
        true
      elsif lock.try_lock
        begin
          yield
        ensure
          lock.unlock
        end
        true
      else
        false
      end
    end

    def write_to(connection_id, message)
      connection = @mutex.synchronize { @connections[connection_id] }
      if connection
        send_to_connection(connection, message.to_json, "<pull>")
      end
    end

    # Send a session_revoked message and close all connections tied to the given session IDs.
    def close_sessions(session_ids)
      targets = @mutex.synchronize do
        # evilution:equivalent: filter is select
        @connections.values.select { |c| c.session_id && session_ids.include?(c.session_id) }
      end

      message = { type: "session_revoked" }.to_json
      fan_out(targets) do |connection|
        begin
          Websocket.send_message(connection.websocket, message, timeout: CLOSE_TIMEOUT)
        rescue StandardError => e
          APP_LOGGER.error { "[ConnectionManager] Error sending session_revoked to conn #{connection.id}: #{e.class}: #{e}" }
        end
        Websocket.close_going_away(connection.websocket, "session revoked")
        unregister(connection.id)
      end

      # evilution:equivalent: an Array's length is its size
      closed = targets.size
      if closed.positive?
        APP_LOGGER.info { "[ConnectionManager] Closed #{closed} connection(s) for revoked sessions" }
      end
    end

    # Close the connections whose session is gone or expired, however it
    # ended and in whichever process: a socket's session is otherwise only
    # checked when it connects. Without a `session_revoked`, since the browser
    # may have signed in again meanwhile, and that message would end the new
    # session too. The client reconnects, and is sent to the login page if
    # that is refused. Returns the number of connections closed.
    def close_ended_sessions
      connections = @mutex.synchronize { @connections.values }
      if connections.empty?
        0
      else
        unexpired = Session.unexpired_ids(connections.map(&:session_id)).to_set
        ended = connections.reject { |connection| unexpired.include?(connection.session_id) }
        close_and_unregister(ended, "session ended")
        ended.size
      end
    end

    # Counts the sessions of the open connections as active
    def touch_sessions
      session_ids = @mutex.synchronize { @connections.values }.map(&:session_id)
      Session.touch_connected(session_ids) if session_ids.any?
    end

    # Close every connection with a GOING_AWAY frame and empty the registry.
    # Called when the worker begins shutting down (see config.ru): an open
    # websocket parks its request fiber in `connection.read` forever, which
    # async-http's defer_stop turns into a graceful-stop deadlock — the
    # worker hangs until falcon-host / podman SIGKILL it. Closing here lets
    # the read loops finish, the worker drain in milliseconds, and clients
    # reconnect immediately instead of discovering a dead TCP connection
    # later. All at once, so clients that stopped reading don't use up the
    # worker's time to stop. Returns the number of connections closed.
    def close_all
      targets = @mutex.synchronize { @connections.values }
      close_and_unregister(targets, "server shutting down")
      # evilution:equivalent: an Array's length is its size
      closed = targets.size
      if closed.positive?
        APP_LOGGER.info { "[ConnectionManager] Closed #{closed} connection(s) for shutdown" }
      end
      closed
    end

    def connection_count
      # evilution:equivalent: a Hash's length is its size
      @mutex.synchronize { @connections.size }
    end

    private

    def prune(connections)
      connections.each do |connection|
        APP_LOGGER.info { "[ConnectionManager] Pruning stale connection #{connection.id}" }
      end
      close_and_unregister(connections, "idle timeout")
    end

    def close_and_unregister(connections, reason)
      fan_out(connections) do |connection|
        Websocket.close_going_away(connection.websocket, reason)
        unregister(connection.id)
      end
    end

    # Run `block` against each connection on its own fiber, awaiting all of
    # them before returning. Not capped, so slow clients never keep others
    # waiting for their turn: use it for writes, not for database work.
    # `Sync` runs inline if a reactor is already current (the listener and
    # keepalive fibers) and spins one up otherwise (specs, ad-hoc calls).
    def fan_out(connections)
      Sync do
        barrier = Async::Barrier.new
        # evilution:equivalent: the fibers are awaited together, so the order they start in doesn't matter
        connections.each do |connection|
          barrier.async { yield(connection) }
        end
        barrier.wait
      end
    end

    def send_to_connection(connection, json_message, label)
      Websocket.send_message(connection.websocket, json_message)
    rescue StandardError => e
      APP_LOGGER.error { "[ConnectionManager] Error writing #{label} to conn #{connection.id}: #{Websocket.describe_error(e)}" }
      unregister(connection.id)
    end

    # Internal connection struct.
    class Connection
      attr_reader :id, :websocket, :user_id, :session_id, :protocol_version, :cursors, :pull_lock
      attr_accessor :last_pong_at, :client_id

      def initialize(id:, websocket:, user_id:, session_id:, protocol_version:)
        @id = id
        @websocket = websocket
        @user_id = user_id
        @session_id = session_id
        @protocol_version = protocol_version
        @cursors = {}
        @pull_lock = Mutex.new
        @last_pong_at = Time.now
      end
    end
  end
end
