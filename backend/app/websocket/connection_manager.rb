# frozen_string_literal: true

require "async"
require "async/barrier"
require "async/semaphore"
require "json"

module Websocket
  # Topic-based pub/sub registry for WebSocket connections.
  #
  # A connection subscribes to one or more Topic instances
  # (`Topic.workspace(id)` / `Topic.user(id)`); a broadcast names the
  # topic and fans out to every connection in it. The kind of audience
  # is carried as data on the Topic value object, not sniffed from a
  # string prefix.
  #
  # Each falcon-host worker is a forked process with one reactor and one
  # thread, so this singleton is only ever touched by fibers cooperatively
  # scheduled on that single thread — fiber boundaries already serialise
  # access. The mutex is kept as a cheap defensive guard (uncontended
  # futex, near-zero cost) in case anything ever sneaks a real OS thread
  # in here.
  class ConnectionManager
    include Singleton

    # Cap on per-broadcast / per-keepalive-tick fan-out fibers. Each child
    # does one `write` + `flush`, so a slow TCP receiver only stalls its
    # own fiber — other clients deliver in parallel. Sized well above
    # realistic per-topic connection counts but well below the Sequel pool
    # so writes never crowd request connections.
    WRITE_CONCURRENCY = 32

    def initialize
      @mutex = Mutex.new
      @connections = {}
      @topic_connections = {}
    end

    def register(websocket, user_id, session_id = nil, protocol_version: 0)
      connection_id = SecureRandom.uuid
      uid = user_id.to_s
      total = 0
      @mutex.synchronize do
        @connections[connection_id] = Connection.new(
          id: connection_id,
          websocket: websocket,
          user_id: uid,
          session_id: session_id,
          protocol_version: protocol_version
        )
        total = @connections.size
      end
      APP_LOGGER.info { "[ConnectionManager] User #{uid} connected (conn: #{connection_id}, total: #{total})" }
      connection_id
    end

    def unregister(connection_id)
      user_id = nil
      total = nil
      @mutex.synchronize do
        connection = @connections.delete(connection_id)
        return unless connection

        user_id = connection.user_id
        connection.topics.each do |topic|
          subs = @topic_connections[topic]
          next unless subs

          subs.delete(connection_id)
          @topic_connections.delete(topic) if subs.empty?
        end
        total = @connections.size
      end
      APP_LOGGER.info { "[ConnectionManager] User #{user_id} disconnected (conn: #{connection_id}, total: #{total})" }
    end

    # Subscribe a connection to one or more topics. Idempotent — re-subscribing
    # to an existing topic is a no-op. Topics must be Topic instances; mixing
    # string and Topic keys would silently miss the hash lookup at broadcast.
    def subscribe(connection_id, *topics)
      return if topics.empty?

      validate_topics!(topics)

      @mutex.synchronize do
        connection = @connections[connection_id]
        return unless connection

        topics.each do |topic|
          next if connection.topics.include?(topic)

          connection.topics.add(topic)
          (@topic_connections[topic] ||= Set.new).add(connection_id)
        end
      end
    end

    # Unsubscribe a connection from one or more topics. Topics the connection
    # wasn't subscribed to are silently skipped.
    def unsubscribe(connection_id, *topics)
      return if topics.empty?

      validate_topics!(topics)

      @mutex.synchronize do
        connection = @connections[connection_id]
        return unless connection

        topics.each do |topic|
          next unless connection.topics.delete?(topic)

          subs = @topic_connections[topic]
          next unless subs

          subs.delete(connection_id)
          @topic_connections.delete(topic) if subs.empty?
        end
      end
    end

    def subscribed?(connection_id, topic)
      raise ArgumentError, "ConnectionManager#subscribed? requires a Topic, got #{topic.class}" unless topic.is_a?(Topic)

      @mutex.synchronize do
        connection = @connections[connection_id]
        return false unless connection

        connection.topics.include?(topic)
      end
    end

    # Replace the membership the connection holds for the given workspace.
    # Per-workspace because a connection is now subscribed to every workspace
    # the user belongs to, and the right membership for permission attachment
    # depends on which workspace a broadcast names.
    def set_membership(connection_id, workspace_id, membership)
      @mutex.synchronize do
        connection = @connections[connection_id]
        return unless connection

        if membership
          connection.memberships[workspace_id.to_s] = membership
        else
          connection.memberships.delete(workspace_id.to_s)
        end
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
      stale = []
      fresh = []

      @mutex.synchronize { @connections.dup }.each do |connection_id, connection|
        if connection.last_pong_at < deadline
          stale << [connection_id, connection]
        else
          fresh << [connection_id, connection]
        end
      end

      fan_out(fresh) do |connection_id, connection|
        connection.websocket.write({ type: "ping" }.to_json)
        connection.websocket.flush
      rescue StandardError => e
        APP_LOGGER.error { "[ConnectionManager] Error pinging conn #{connection_id}: #{e.class}: #{e.message}\n#{e.backtrace&.first(5)&.join("\n")}" }
        stale << [connection_id, connection]
      end

      stale.each do |connection_id, connection|
        APP_LOGGER.info { "[ConnectionManager] Pruning stale connection #{connection_id}" }
        close_websocket(connection.websocket)
        unregister(connection_id)
      end

      stale.size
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
        cursors = @connections[connection_id]&.cursors
        cursors[scope] = nil if cursors && !cursors.key?(scope)
      end
    end

    def follows?(connection_id, scope)
      @mutex.synchronize { @connections[connection_id]&.cursors&.key?(scope) || false }
    end

    def unfollow(connection_id, scope)
      @mutex.synchronize { @connections[connection_id]&.cursors&.delete(scope) }
    end

    # Connections following a scope by cursor, for SyncPoker.
    def pullers_for(scope)
      @mutex.synchronize do
        @connections.values.select { |c| c.cursors.key?(scope) }.map(&:id)
      end
    end

    # The sync client a connection pulls for, to tell it which of that
    # client's mutations each message includes
    def set_client_id(connection_id, client_id)
      @mutex.synchronize do
        connection = @connections[connection_id]
        connection.client_id = client_id if connection
      end
    end

    def client_id_for(connection_id)
      @mutex.synchronize { @connections[connection_id]&.client_id }
    end

    def user_id_for(connection_id)
      @mutex.synchronize { @connections[connection_id]&.user_id }
    end

    # Pulls on one connection run one at a time, so the cursor it holds is
    # always the one last sent.
    def with_pull_lock(connection_id, &)
      connection = @mutex.synchronize { @connections[connection_id] }
      connection&.pull_lock&.synchronize(&)
    end

    def write_to(connection_id, message)
      connection = @mutex.synchronize { @connections[connection_id] }
      send_to_connection(connection, connection_id, message.to_json, "<pull>") if connection
    end

    # Broadcast a message to every connection subscribed to the topic.
    #
    # When `policy_context` is supplied AND `topic.workspace?`, permissions
    # are attached per-recipient using the membership that connection holds
    # for that workspace. User-topic broadcasts ignore the policy context —
    # the addressee is the audience, no per-viewer permission diff applies.
    def broadcast(topic, message, policy_context: nil)
      raise ArgumentError, "ConnectionManager#broadcast requires a Topic, got #{topic.class}" unless topic.is_a?(Topic)

      connection_ids = @mutex.synchronize { (@topic_connections[topic] || Set.new).to_a }
      return if connection_ids.empty?

      use_policy = policy_context && topic.workspace?
      json_message = message.to_json unless use_policy

      fan_out(connection_ids) do |connection_id|
        connection = @mutex.synchronize { @connections[connection_id] }
        # Protocol 3 connections follow the change log instead
        next if connection.nil? || connection.pulls?

        if use_policy
          membership = connection.memberships[topic.id]
          payload = attach_permissions(message, membership, policy_context).to_json
          send_to_connection(connection, connection_id, payload, topic)
        else
          send_to_connection(connection, connection_id, json_message, topic)
        end
      end
    end

    # Send a message directly to specific connections without going through
    # a topic. Used by the listener's new-workspace bootstrap to ship a
    # WorkspaceSync to the connections that just joined a workspace, before
    # the topic subscription is observable.
    def send_to_connections(connection_ids, message)
      return if connection_ids.empty?

      json_message = message.to_json

      fan_out(connection_ids) do |connection_id|
        connection = @mutex.synchronize { @connections[connection_id] }
        next if connection.nil? || connection.pulls?

        send_to_connection(connection, connection_id, json_message, "<direct>")
      end
    end

    def connections_for_user(user_id)
      uid = user_id.to_s
      @mutex.synchronize do
        @connections.values.select { |c| c.user_id == uid }.map(&:id)
      end
    end

    # Send a session_revoked message and close all connections tied to the given session IDs.
    def close_sessions(session_ids)
      return if session_ids.empty?

      id_set = session_ids.to_set
      targets = @mutex.synchronize do
        @connections.values.select { |c| c.session_id && id_set.include?(c.session_id) }
      end

      message = { type: "session_revoked" }.to_json
      targets.each do |connection|
        begin
          connection.websocket.write(message)
          connection.websocket.flush
        rescue StandardError => e
          APP_LOGGER.error { "[ConnectionManager] Error sending session_revoked to conn #{connection.id}: #{e.class}: #{e.message}" }
        end
        close_websocket(connection.websocket)
        unregister(connection.id)
      end

      APP_LOGGER.info { "[ConnectionManager] Closed #{targets.size} connection(s) for revoked sessions" } if targets.any?
    end

    # Close every connection with a GOING_AWAY frame and empty the registry.
    # Called when the worker begins shutting down (see config.ru): an open
    # websocket parks its request fiber in `connection.read` forever, which
    # async-http's defer_stop turns into a graceful-stop deadlock — the
    # worker hangs until falcon-host / podman SIGKILL it. Closing here lets
    # the read loops finish, the worker drain in milliseconds, and clients
    # reconnect immediately instead of discovering a dead TCP connection
    # later. Returns the number of connections closed.
    def close_all
      targets = @mutex.synchronize { @connections.values }
      targets.each do |connection|
        close_websocket(connection.websocket, "server shutting down")
        unregister(connection.id)
      end
      APP_LOGGER.info { "[ConnectionManager] Closed #{targets.size} connection(s) for shutdown" } if targets.any?
      targets.size
    end

    def connection_count
      @mutex.synchronize { @connections.size }
    end

    private

    def validate_topics!(topics)
      bad = topics.reject { |t| t.is_a?(Topic) }
      return if bad.empty?

      raise ArgumentError, "ConnectionManager: topics must be Topic instances, got #{bad.map(&:class).uniq.inspect}"
    end

    # Run `block` against each item in `items` on its own fiber under a
    # bounded semaphore, awaiting all of them before returning. `Sync`
    # runs inline if a reactor is already current (the listener and
    # keepalive fibers) and spins one up otherwise (specs, ad-hoc calls).
    def fan_out(items)
      return if items.empty?

      Sync do
        barrier = Async::Barrier.new
        semaphore = Async::Semaphore.new(WRITE_CONCURRENCY, parent: barrier)
        items.each do |item|
          semaphore.async { yield(*item) }
        end
        barrier.wait
      end
    end

    def attach_permissions(message, membership, policy_context)
      PermissionAttacher.attach_to_message(message, membership, policy_context)
    end

    # Best-effort close with a close frame; the peer may already be gone.
    def close_websocket(websocket, reason = "idle timeout")
      websocket.close(Protocol::WebSocket::Error::GOING_AWAY, reason)
    rescue StandardError
      nil
    end

    def send_to_connection(connection, connection_id, json_message, topic)
      connection.websocket.write(json_message)
      connection.websocket.flush
    rescue StandardError => e
      APP_LOGGER.error { "[ConnectionManager] Error broadcasting to #{topic}, conn #{connection_id}: #{e.class}: #{e.message}\n#{e.backtrace&.first(5)&.join("\n")}" }
      unregister(connection_id)
    end

    # Internal connection struct.
    class Connection
      # Protocol 3 is where clients start following the change log
      PULL_PROTOCOL_VERSION = 3

      attr_reader :id, :websocket, :user_id, :session_id, :topics, :memberships,
                  :protocol_version, :cursors, :pull_lock
      attr_accessor :last_pong_at, :client_id

      def initialize(
        id:,
        websocket:,
        user_id:,
        session_id:,
        protocol_version: 0,
        last_pong_at: Time.now
      )
        @id = id
        @websocket = websocket
        @user_id = user_id
        @session_id = session_id
        @protocol_version = protocol_version
        @topics = Set.new
        @memberships = {}
        @cursors = {}
        @pull_lock = Mutex.new
        @last_pong_at = last_pong_at
      end

      def pulls?
        @protocol_version >= PULL_PROTOCOL_VERSION
      end
    end
  end
end
