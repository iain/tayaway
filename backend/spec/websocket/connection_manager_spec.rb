# frozen_string_literal: true

require "spec_helper"

# Minimal stand-in for a Falcon/roda-websockets connection object.
# The websocket is T.untyped in production code so there is no class to
# verify against. Defined at top-level to satisfy RSpec/LeakyConstantDeclaration.
class FakeWebsocket
  attr_reader :written

  def initialize
    @written = []
    @flushed = false
    @closed = false
  end

  def write(msg)
    @written << msg
  end

  def flush
    @flushed = true
  end

  def close(_code = nil, _reason = nil)
    @closed = true
  end

  def closed?
    @closed
  end
end

# A FakeWebsocket that raises on write and close, simulating a broken connection.
class BrokenWebsocket
  def write(_msg)
    raise StandardError, "broken pipe"
  end

  def flush; end

  def close(_code = nil, _reason = nil)
    raise StandardError, "already gone"
  end
end

# A FakeWebsocket whose `write` parks until the supplied notification is
# signalled. Lets specs assert that a slow client's write does not delay
# delivery to other clients.
class BlockingWebsocket
  attr_reader :write_count

  def initialize(release)
    @release = release
    @write_count = 0
  end

  def write(_msg)
    @release.wait
    @write_count += 1
  end

  def flush; end
end

# Lifecycle + ancillary behaviour for ConnectionManager. Following scopes
# by cursor is covered by pull_delivery_spec.rb.
RSpec.describe Websocket::ConnectionManager do
  subject(:manager) { described_class.instance }

  before do
    manager.instance_variable_get(:@connections).clear
  end

  describe "#register" do
    it "returns a unique connection ID" do
      id1 = manager.register(FakeWebsocket.new, SecureRandom.uuid)
      id2 = manager.register(FakeWebsocket.new, SecureRandom.uuid)

      expect(id1).not_to eq(id2)
    end

    it "increments connection count" do
      expect { manager.register(FakeWebsocket.new, SecureRandom.uuid) }
        .to change(manager, :connection_count).by(1)
    end

    it "[SYNC-G-1101] logs each connection with its protocol, for reconnect rates" do
      lines = []
      allow(APP_LOGGER).to receive(:info) { |&block| lines << block.call }

      manager.register(FakeWebsocket.new, SecureRandom.uuid, protocol_version: 3)

      expect(lines).to include("[SyncMetrics] connect protocol=3 total=1")
    end

    it "initialises last_pong_at to now" do
      before_time = Time.now
      id = manager.register(FakeWebsocket.new, "user-1")
      after_time = Time.now

      connection = manager.instance_variable_get(:@connections)[id]
      expect(connection.last_pong_at).to be_between(before_time, after_time)
    end
  end

  describe "#unregister" do
    it "decrements connection count" do
      user_id = SecureRandom.uuid
      conn_id = manager.register(FakeWebsocket.new, user_id)

      expect { manager.unregister(conn_id) }
        .to change(manager, :connection_count).by(-1)
    end

    it "stops following the scopes it followed" do
      conn_id = manager.register(FakeWebsocket.new, SecureRandom.uuid)
      manager.follow(conn_id, "workspace:abc")

      manager.unregister(conn_id)

      expect(manager.pullers_for("workspace:abc")).to be_empty
    end

    it "is a no-op for an unknown connection ID" do
      expect { manager.unregister(SecureRandom.uuid) }.not_to raise_error
    end

    it "does not log when the connection is not found" do
      allow(APP_LOGGER).to receive(:info)

      manager.unregister(SecureRandom.uuid)

      expect(APP_LOGGER).not_to have_received(:info).with(anything)
    end

    it "logs with the correct user ID and total when the connection is found" do
      logged_messages = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged_messages << block.call }

      user_id = SecureRandom.uuid
      conn_id = manager.register(FakeWebsocket.new, user_id)
      manager.register(FakeWebsocket.new, SecureRandom.uuid) # one extra connection

      manager.unregister(conn_id)

      expect(APP_LOGGER).to have_received(:info).at_least(:once)
      unregister_log = logged_messages.find { |msg| msg.include?("total: 1") }
      expect(unregister_log).to include(user_id)
    end
  end

  describe "#update_last_pong" do
    it "updates last_pong_at and returns true for a registered connection" do
      id = manager.register(FakeWebsocket.new, "user-1")

      # Backdate the timestamp via the prop setter
      connection = manager.instance_variable_get(:@connections)[id]
      old_time = Time.now - 120
      connection.last_pong_at = old_time

      expect(manager.update_last_pong(id)).to be(true)
      expect(connection.last_pong_at).to be > old_time
    end

    it "returns false for an unknown connection ID" do
      expect(manager.update_last_pong("nonexistent-id")).to be(false)
    end
  end

  describe "#ping_all" do
    it "sends a ping to all active connections" do
      ws1 = FakeWebsocket.new
      ws2 = FakeWebsocket.new
      manager.register(ws1, "user-1")
      manager.register(ws2, "user-2")

      manager.ping_all(idle_timeout: 90)

      expect(ws1.written).to include({ type: "ping" }.to_json)
      expect(ws2.written).to include({ type: "ping" }.to_json)
    end

    it "[SYNC-G-1006] prunes connections that have not ponged within the idle timeout" do
      id = manager.register(FakeWebsocket.new, "user-1")

      # Backdate last_pong_at beyond the idle timeout
      connection = manager.instance_variable_get(:@connections)[id]
      connection.last_pong_at = Time.now - 120

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(1)
      expect(manager.connection_count).to eq(0)
    end

    it "closes the websocket of a pruned connection so the client reconnects" do
      # Unregistering alone leaves the socket open: the client keeps
      # exchanging pings over a connection that is gone from the registry
      # and silently stops syncing. Closing makes the client's onclose
      # fire, which triggers a reconnect and a fresh sync.
      ws = FakeWebsocket.new
      id = manager.register(ws, "user-1")
      manager.instance_variable_get(:@connections)[id].last_pong_at = Time.now - 120

      manager.ping_all(idle_timeout: 90)

      expect(ws.closed?).to be(true)
    end

    it "still prunes when closing the websocket raises" do
      id = manager.register(BrokenWebsocket.new, "user-1")
      manager.instance_variable_get(:@connections)[id].last_pong_at = Time.now - 120

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(1)
      expect(manager.connection_count).to eq(0)
    end

    it "does not ping connections that are already stale" do
      ws = FakeWebsocket.new
      id = manager.register(ws, "user-1")

      connection = manager.instance_variable_get(:@connections)[id]
      connection.last_pong_at = Time.now - 120

      manager.ping_all(idle_timeout: 90)

      expect(ws.written).not_to include({ type: "ping" }.to_json)
    end

    it "prunes connections where write raises an error" do
      manager.register(BrokenWebsocket.new, "user-1")

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(1)
      expect(manager.connection_count).to eq(0)
    end

    it "returns zero when there are no connections" do
      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(0)
    end

    it "keeps fresh connections registered" do
      manager.register(FakeWebsocket.new, "user-1")

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(0)
      expect(manager.connection_count).to eq(1)
    end

    it "pings other connections without waiting for a slow client's write" do
      release = Async::Notification.new
      slow = BlockingWebsocket.new(release)
      fast = FakeWebsocket.new
      manager.register(slow, "user-1")
      manager.register(fast, "user-2")

      Sync do |task|
        ping = task.async { manager.ping_all(idle_timeout: 90) }

        task.sleep(0.01)
        expect(fast.written).not_to be_empty
        expect(slow.write_count).to eq(0)

        release.signal
        ping.wait
        expect(slow.write_count).to eq(1)
      end
    end
  end

  describe "#close_sessions" do
    it "sends session_revoked, closes the websocket, and unregisters matching connections" do
      session_id = SecureRandom.uuid
      ws = FakeWebsocket.new
      manager.register(ws, SecureRandom.uuid, session_id)

      manager.close_sessions([session_id])

      expect(ws.written).to include({ type: "session_revoked" }.to_json)
      expect(ws.closed?).to be(true)
      expect(manager.connection_count).to eq(0)
    end

    it "does not affect connections with a different session_id" do
      ws_target = FakeWebsocket.new
      ws_other = FakeWebsocket.new
      target_sid = SecureRandom.uuid
      other_sid = SecureRandom.uuid

      manager.register(ws_target, SecureRandom.uuid, target_sid)
      manager.register(ws_other, SecureRandom.uuid, other_sid)

      manager.close_sessions([target_sid])

      expect(ws_target.written).to include({ type: "session_revoked" }.to_json)
      expect(ws_other.written).to be_empty
      expect(manager.connection_count).to eq(1)
    end

    it "skips connections with nil session_id" do
      ws = FakeWebsocket.new
      manager.register(ws, SecureRandom.uuid) # no session_id

      manager.close_sessions([SecureRandom.uuid])

      expect(ws.written).to be_empty
      expect(manager.connection_count).to eq(1)
    end

    it "is a no-op when session_ids is empty" do
      ws = FakeWebsocket.new
      manager.register(ws, SecureRandom.uuid, SecureRandom.uuid)

      manager.close_sessions([])

      expect(ws.written).to be_empty
      expect(manager.connection_count).to eq(1)
    end

    it "handles write errors gracefully and still unregisters" do
      session_id = SecureRandom.uuid
      manager.register(BrokenWebsocket.new, SecureRandom.uuid, session_id)

      expect { manager.close_sessions([session_id]) }.not_to raise_error
      expect(manager.connection_count).to eq(0)
    end
  end

  describe "#close_all" do
    it "closes every websocket, empties the registry, and returns the count" do
      ws1 = FakeWebsocket.new
      ws2 = FakeWebsocket.new
      manager.register(ws1, SecureRandom.uuid)
      manager.register(ws2, SecureRandom.uuid)

      expect(manager.close_all).to eq(2)
      expect(ws1.closed?).to be true
      expect(ws2.closed?).to be true
      expect(manager.connection_count).to eq(0)
    end

    it "keeps closing when a connection raises" do
      ok = FakeWebsocket.new
      manager.register(BrokenWebsocket.new, SecureRandom.uuid)
      manager.register(ok, SecureRandom.uuid)

      expect { manager.close_all }.not_to raise_error
      expect(ok.closed?).to be true
      expect(manager.connection_count).to eq(0)
    end
  end

  describe "#connection_count" do
    it "returns 0 when no connections are registered" do
      expect(manager.connection_count).to eq(0)
    end

    it "reflects the current number of registered connections" do
      manager.register(FakeWebsocket.new, SecureRandom.uuid)
      manager.register(FakeWebsocket.new, SecureRandom.uuid)

      expect(manager.connection_count).to eq(2)
    end
  end
end
