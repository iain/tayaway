# frozen_string_literal: true

require "spec_helper"

# Minimal stand-in for a WebSocket connection object (T.untyped in production).
# Defined at top-level to satisfy RSpec/LeakyConstantDeclaration.
class FakeWsConnection
  attr_reader :written, :close_code, :close_reason

  def initialize
    @written = []
    @closed = false
  end

  def write(msg)
    @written << msg
  end

  def close(code = nil, reason = nil)
    @closed = true
    @close_code = code
    @close_reason = reason
  end

  def closed?
    @closed
  end
end

RSpec.describe Websocket::MessageHandler do
  let(:connection) { FakeWsConnection.new }
  let(:connection_id) { SecureRandom.uuid }
  let(:user_id) { SecureRandom.uuid }

  def answers
    connection.written.map { |message| JSON.parse(message, symbolize_names: true) }
  end

  describe ".handle" do
    context "when message type is ping" do
      it "writes a pong response, with the server's version" do
        allow(Websocket::ConnectionManager.instance).to receive(:update_last_pong).and_return(true)
        allow(APP_CONFIG).to receive(:git_sha).and_return("abc123")

        described_class.handle(connection, connection_id, user_id, { type: "ping" }.to_json)

        expect(answers).to eq([{ type: "pong", gitSha: "abc123" }])
      end

      it "treats the inbound ping as the liveness signal and bumps last_pong_at" do
        # The browser only ever sends `ping` — it never sends `pong`. So the
        # server-side keepalive's freshness check has to update last_pong_at
        # on the inbound ping, otherwise every connection gets pruned ~90s
        # after it opens.
        allow(Websocket::ConnectionManager.instance).to receive(:update_last_pong).and_return(true)

        described_class.handle(connection, connection_id, user_id, { type: "ping" }.to_json)

        expect(Websocket::ConnectionManager.instance).to have_received(:update_last_pong).with(connection_id)
      end

      it "closes the connection instead of ponging when it is no longer registered" do
        # A pruned-but-still-open socket must not receive a pong: the client
        # would keep trusting a connection that is subscribed to nothing and
        # never syncs. Closing makes the client reconnect and resync.
        described_class.handle(connection, connection_id, user_id, { type: "ping" }.to_json)

        expect(connection.closed?).to be(true)
        expect(connection.close_code).to eq(Protocol::WebSocket::Error::GOING_AWAY)
        expect(connection.close_reason).to eq("not registered")
        expect(connection.written).to be_empty
      end

      it "answers nothing when closing an unregistered connection fails" do
        allow(connection).to receive(:close).and_raise(IOError)

        described_class.handle(connection, connection_id, user_id, { type: "ping" }.to_json)

        expect(connection.written).to be_empty
      end
    end

    context "when message type is pull" do
      before { allow(Websocket::PullDelivery).to receive(:pull) }

      it "pulls the scope from the cursor, with what the client asked for" do
        scope = "workspace:#{SecureRandom.uuid}"
        focus = SecureRandom.uuid

        described_class.handle(connection, connection_id, user_id, {
          type: "pull", scope: scope, cursor: "abc", verify: true, firstLoad: true, focusEventId: focus,
          requestId: "r-1"
        }.to_json
        )

        expect(Websocket::PullDelivery).to have_received(:pull).with(
          Websocket::ConnectionManager.instance, connection_id, scope,
          cursor: "abc", verify: true, first_load: true, focus_event_id: focus, request_id: "r-1"
        )
        expect(connection.written).to be_empty
      end

      it "takes only true as asking to verify or for a first load" do
        described_class.handle(connection, connection_id, user_id, {
          type: "pull", scope: "personal", verify: "yes", firstLoad: 1
        }.to_json
        )

        expect(Websocket::PullDelivery).to have_received(:pull).with(
          anything, connection_id, "personal",
          cursor: nil, verify: false, first_load: false, focus_event_id: nil, request_id: nil
        )
      end

      it "tells verifying apart from a first load" do
        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal", verify: true }.to_json)

        expect(Websocket::PullDelivery).to have_received(:pull).with(
          anything, anything, anything, hash_including(verify: true, first_load: false)
        )
      end

      it "hands a pull without a scope on, for the delivery to refuse" do
        described_class.handle(connection, connection_id, user_id, { type: "pull" }.to_json)

        expect(Websocket::PullDelivery).to have_received(:pull).with(anything, anything, "", anything)
      end

      it "pulls a scope given as something other than a string by its text" do
        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: 42 }.to_json)

        expect(Websocket::PullDelivery).to have_received(:pull).with(anything, anything, "42", anything)
      end

      it "remembers the client the pull names" do
        manager = Websocket::ConnectionManager.instance
        allow(manager).to receive(:set_client_id)
        client = SecureRandom.uuid

        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal", clientId: client }.to_json)

        expect(manager).to have_received(:set_client_id).with(connection_id, client)
      end

      it "[SYNC-G-805] records the protocol version the client connected with, for version resets" do
        user = TestFactories.user
        registered = Websocket::ConnectionManager.instance.register(connection, user[:id], nil, protocol_version: 7)
        client = SecureRandom.uuid

        described_class.handle(connection, registered, user[:id], { type: "pull", scope: "personal", clientId: client }.to_json)

        expect(DB[:sync_clients].where(client_id: client).select_map(%i[user_id protocol_version]))
          .to eq([[user[:id], 7]])
      ensure
        Websocket::ConnectionManager.instance.unregister(registered)
      end

      it "remembers a client given as something other than a string by its text" do
        manager = Websocket::ConnectionManager.instance
        allow(manager).to receive(:set_client_id)

        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal", clientId: 42 }.to_json)

        expect(manager).to have_received(:set_client_id).with(connection_id, "42")
      end

      it "leaves the client alone when the pull names none" do
        manager = Websocket::ConnectionManager.instance
        allow(manager).to receive(:set_client_id)

        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal" }.to_json)
        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal", clientId: nil }.to_json)

        expect(manager).not_to have_received(:set_client_id)
      end
    end

    # A client that switched workspace stops caring about the one it left;
    # followed, every poke there would still run a pull for it
    context "when message type is unfollow" do
      it "stops following the scope" do
        manager = Websocket::ConnectionManager.instance
        registered = manager.register(connection, user_id, nil, protocol_version: 3)
        scope = "workspace:#{SecureRandom.uuid}"
        manager.follow(registered, scope)

        described_class.handle(connection, registered, user_id, { type: "unfollow", scope: scope }.to_json)

        expect(manager.pullers_for(scope)).to be_empty
        expect(connection.written).to be_empty
      ensure
        manager.unregister(registered)
      end

      it "unfollows under the connection's pull lock, so a pull running now can't follow again" do
        manager = Websocket::ConnectionManager.instance
        registered = manager.register(connection, user_id, nil, protocol_version: 3)
        scope = "workspace:#{SecureRandom.uuid}"
        manager.follow(registered, scope)
        allow(manager).to receive(:unfollow).and_call_original
        allow(manager).to receive(:with_pull_lock).and_wrap_original do |original, id, &block|
          expect(manager).not_to have_received(:unfollow)
          original.call(id, &block)
        end

        described_class.handle(connection, registered, user_id, { type: "unfollow", scope: scope }.to_json)

        expect(manager).to have_received(:with_pull_lock).with(registered)
        expect(manager).to have_received(:unfollow).with(registered, scope)
      ensure
        manager.unregister(registered)
      end
    end

    it "unfollows a scope given as something other than a string by its text" do
      manager = Websocket::ConnectionManager.instance
      registered = manager.register(connection, user_id, nil, protocol_version: 3)
      allow(manager).to receive(:unfollow)

      described_class.handle(connection, registered, user_id, { type: "unfollow", scope: 42 }.to_json)
      described_class.handle(connection, registered, user_id, { type: "unfollow" }.to_json)

      expect(manager).to have_received(:unfollow).with(registered, "42")
      expect(manager).to have_received(:unfollow).with(registered, "")
      expect(connection.written).to be_empty
    ensure
      manager.unregister(registered)
    end

    it "answers a message without a type as unknown" do
      described_class.handle(connection, connection_id, user_id, {}.to_json)

      expect(answers).to eq([{ type: "error", message: "Unknown message type" }])
    end

    context "when message type is unknown" do
      it "writes an error response" do
        described_class.handle(connection, connection_id, user_id, { type: "unknown" }.to_json)

        expect(answers).to eq([{ type: "error", message: "Unknown message type" }])
      end
    end

    # Async::Stop is how a fiber is cancelled; swallowing it would keep a
    # closing connection's handler running
    it "lets an exception that isn't an error through" do
      allow(Websocket::PullDelivery).to receive(:pull).and_raise(Async::Stop)

      expect do
        described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal" }.to_json)
      end.to raise_error(Async::Stop)
    end

    it "lets an exception that isn't an error through while closing" do
      allow(connection).to receive(:close).and_raise(Async::Stop)

      expect do
        described_class.handle(connection, connection_id, user_id, { type: "ping" }.to_json)
      end.to raise_error(Async::Stop)
    end

    it "keeps its helpers private" do
      expect(described_class).not_to respond_to(:close_connection)
    end

    it "answers a message that isn't JSON with an error" do
      described_class.handle(connection, connection_id, user_id, "{not json")

      expect(answers).to eq([{ type: "error", message: "Invalid JSON" }])
    end

    it "logs a failure handling a message, and answers without its details" do
      allow(Websocket::PullDelivery).to receive(:pull).and_raise(StandardError, "secret detail")
      allow(APP_LOGGER).to receive(:error)

      described_class.handle(connection, connection_id, user_id, { type: "pull", scope: "personal" }.to_json)

      expect(answers).to eq([{ type: "error", message: "Internal error" }])
      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to eq("[WebSocket] MessageHandler error: secret detail")
      end
    end
  end
end
