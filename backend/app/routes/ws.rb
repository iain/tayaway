# frozen_string_literal: true

# Route files use `# typed: false` because Roda's DSL (hash_path, r.get,
# r.post, etc.) cannot be statically typed by Sorbet. This is an intentional
# exception to the project-wide `# typed: true` convention. See CLAUDE.md.

require "json"

class App
  hash_branch "ws" do |r|
    # Authenticate via single-use ticket: ws://host/ws?ticket=<jwt>
    ticket_jwt = r.params["ticket"]

    result = Auth::ConsumeWsTicket.call(ticket_jwt: ticket_jwt)

    unless result.success?
      error_msg = result.failure.message
      r.halt [401, { "Content-Type" => "application/json" }, [{ error: error_msg }.to_json]]
    end

    user_id = result.value![:user_id]
    session_id = result.value![:session_id]

    client_version = r.params["v"]

    r.websocket do |connection|
      # Protocol version gate. Mostly belt-and-braces — an outdated client
      # normally gets its 426 fetching the ws-ticket — but this catches the
      # race where a ticket minted just before a deploy is redeemed just
      # after. A typed message (not a bare close code) because the client
      # treats unexplained closes as reconnectable network failures.
      unless ClientProtocol.supported?(client_version)
        connection.write(
          {
            type: "update_required",
            minSupportedVersion: ClientProtocol::MIN_SUPPORTED_VERSION
          }.to_json
        )
        connection.close
        next
      end

      connection_id = Websocket::ConnectionManager.instance.register(
        connection, user_id, session_id, protocol_version: ClientProtocol.parse(client_version)
      )

      # The client learns its workspaces here, then pulls each scope it
      # follows from its own cursor (doc/sync/protocol-redesign.md, section
      # 2); nothing is synced unasked.
      workspace_ids = Workspace.for_user(user_id).map { |w| w.id.to_s }
      connection.write({ type: "authenticated", userId: user_id.to_s, workspaceIds: workspace_ids }.to_json)
      connection.write({ type: "pong", gitSha: APP_CONFIG.git_sha }.to_json)

      begin
        while (message = connection.read)
          Websocket::MessageHandler.handle(connection, connection_id, user_id, message.to_str)
        end
      rescue IOError => e
        # Expected when the server closes the connection itself (idle prune,
        # session revocation, shutdown) — the parked read raises "closed
        # stream". Not a client error, so keep it out of the error log.
        APP_LOGGER.debug { "[WebSocket] Message loop ended: #{e.message}" }
      rescue StandardError => e
        APP_LOGGER.error { "[WebSocket] Error in message loop: #{e.message}" }
      ensure
        Websocket::ConnectionManager.instance.unregister(connection_id)
      end
    end
  end
end
