# frozen_string_literal: true

require "spec_helper"

# Minimal stand-in for a Falcon/roda-websockets connection object.
# The websocket is T.untyped in production code so there is no class to
# verify against. Defined at top-level to satisfy RSpec/LeakyConstantDeclaration.
class FakeWebsocket
  attr_reader :written, :close_frame

  def initialize
    @written = []
    @flushed = 0
    @closed = false
  end

  def write(msg)
    @written << msg
  end

  def flush
    @flushed += 1
  end

  # What reached the peer: each message written before a flush
  def flushed?
    @flushed.positive?
  end

  def close(code = nil, reason = nil)
    @closed = true
    @close_frame = [code, reason]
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
      id1 = manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)
      id2 = manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)

      expect(id1).not_to eq(id2)
    end

    it "increments connection count" do
      expect { manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3) }
        .to change(manager, :connection_count).by(1)
    end

    it "[SYNC-G-1101] logs each connection with its protocol, for reconnect rates" do
      lines = []
      allow(APP_LOGGER).to receive(:info) { |&block| lines << block.call }

      manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)

      expect(lines).to include("[SyncMetrics] connect protocol=3 total=1")
    end

    it "initialises last_pong_at to now" do
      before_time = Time.now
      id = manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)
      after_time = Time.now

      connection = manager.instance_variable_get(:@connections)[id]
      expect(connection.last_pong_at).to be_between(before_time, after_time)
    end
  end

  describe "#unregister" do
    it "decrements connection count" do
      user_id = SecureRandom.uuid
      conn_id = manager.register(FakeWebsocket.new, user_id, nil, protocol_version: 3)

      expect { manager.unregister(conn_id) }
        .to change(manager, :connection_count).by(-1)
    end

    it "stops following the scopes it followed" do
      conn_id = manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)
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
      conn_id = manager.register(FakeWebsocket.new, user_id, nil, protocol_version: 3)
      manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3) # one extra connection

      manager.unregister(conn_id)

      expect(APP_LOGGER).to have_received(:info).at_least(:once)
      unregister_log = logged_messages.find { |msg| msg.include?("total: 1") }
      expect(unregister_log).to include(user_id)
    end
  end

  describe "#update_last_pong" do
    it "updates last_pong_at and returns true for a registered connection" do
      id = manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)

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
    # Raises when it doesn't come. Generous, for a busy machine, but under
    # WRITE_TIMEOUT, after which slow clients are dropped.
    def wait_for_ping(task, websocket)
      task.with_timeout(10, Async::TimeoutError, "no ping within 10 seconds") do
        sleep(0.001) while websocket.written.empty?
      end
    end

    it "sends a ping to all active connections" do
      ws1 = FakeWebsocket.new
      ws2 = FakeWebsocket.new
      manager.register(ws1, "user-1", nil, protocol_version: 3)
      manager.register(ws2, "user-2", nil, protocol_version: 3)

      manager.ping_all(idle_timeout: 90)

      expect(ws1.written).to include({ type: "ping" }.to_json)
      expect(ws2.written).to include({ type: "ping" }.to_json)
    end

    it "[SYNC-G-1006] prunes connections that have not ponged within the idle timeout" do
      id = manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)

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
      id = manager.register(ws, "user-1", nil, protocol_version: 3)
      manager.instance_variable_get(:@connections)[id].last_pong_at = Time.now - 120

      manager.ping_all(idle_timeout: 90)

      expect(ws.closed?).to be(true)
    end

    it "still prunes when closing the websocket raises" do
      id = manager.register(BrokenWebsocket.new, "user-1", nil, protocol_version: 3)
      manager.instance_variable_get(:@connections)[id].last_pong_at = Time.now - 120

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(1)
      expect(manager.connection_count).to eq(0)
    end

    it "does not ping connections that are already stale" do
      ws = FakeWebsocket.new
      id = manager.register(ws, "user-1", nil, protocol_version: 3)

      connection = manager.instance_variable_get(:@connections)[id]
      connection.last_pong_at = Time.now - 120

      manager.ping_all(idle_timeout: 90)

      expect(ws.written).not_to include({ type: "ping" }.to_json)
    end

    it "prunes connections where write raises an error" do
      manager.register(BrokenWebsocket.new, "user-1", nil, protocol_version: 3)

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(1)
      expect(manager.connection_count).to eq(0)
    end

    it "returns zero when there are no connections" do
      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(0)
    end

    it "keeps fresh connections registered" do
      manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(0)
      expect(manager.connection_count).to eq(1)
    end

    it "pings other connections without waiting for a slow client's write" do
      release = Async::Notification.new
      slow = BlockingWebsocket.new(release)
      fast = FakeWebsocket.new
      manager.register(slow, "user-1", nil, protocol_version: 3)
      manager.register(fast, "user-2", nil, protocol_version: 3)

      Sync do |task|
        ping = task.async { manager.ping_all(idle_timeout: 90) }

        wait_for_ping(task, fast)
        expect(slow.write_count).to eq(0)

        release.signal
        ping.wait
        expect(slow.write_count).to eq(1)
      ensure
        ping&.stop
      end
    end

    it "pings the others however many clients are slow" do
      release = Async::Notification.new
      100.times { manager.register(BlockingWebsocket.new(release), "user-1", nil, protocol_version: 3) }
      fast = FakeWebsocket.new
      manager.register(fast, "user-2", nil, protocol_version: 3)

      Sync do |task|
        ping = task.async { manager.ping_all(idle_timeout: 90) }
        wait_for_ping(task, fast)

        expect(fast.written).to eq([{ type: "ping" }.to_json])
      ensure
        ping&.stop
      end
    end
  end

  describe "#close_sessions" do
    it "sends session_revoked, closes the websocket, and unregisters matching connections" do
      session_id = SecureRandom.uuid
      ws = FakeWebsocket.new
      manager.register(ws, SecureRandom.uuid, session_id, protocol_version: 3)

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

      manager.register(ws_target, SecureRandom.uuid, target_sid, protocol_version: 3)
      manager.register(ws_other, SecureRandom.uuid, other_sid, protocol_version: 3)

      manager.close_sessions([target_sid])

      expect(ws_target.written).to include({ type: "session_revoked" }.to_json)
      expect(ws_other.written).to be_empty
      expect(manager.connection_count).to eq(1)
    end

    it "skips connections with nil session_id" do
      ws = FakeWebsocket.new
      manager.register(ws, SecureRandom.uuid, nil, protocol_version: 3) # no session_id

      manager.close_sessions([SecureRandom.uuid])

      expect(ws.written).to be_empty
      expect(manager.connection_count).to eq(1)
    end

    it "is a no-op when session_ids is empty" do
      ws = FakeWebsocket.new
      manager.register(ws, SecureRandom.uuid, SecureRandom.uuid, protocol_version: 3)

      manager.close_sessions([])

      expect(ws.written).to be_empty
      expect(manager.connection_count).to eq(1)
    end

    it "handles write errors gracefully and still unregisters" do
      session_id = SecureRandom.uuid
      manager.register(BrokenWebsocket.new, SecureRandom.uuid, session_id, protocol_version: 3)

      expect { manager.close_sessions([session_id]) }.not_to raise_error
      expect(manager.connection_count).to eq(0)
    end
  end

  describe "#close_ended_sessions" do
    let(:websocket) { FakeWebsocket.new }

    def connect(session_id)
      manager.register(websocket, SecureRandom.uuid, session_id, protocol_version: 3)
    end

    it "closes the connection of a session that was deleted" do
      session_id = TestFactories.session[:id]
      connect(session_id)
      DB[:sessions].where(id: session_id).delete

      expect(manager.close_ended_sessions).to eq(1)
      expect(websocket.close_frame).to eq([Protocol::WebSocket::Error::GOING_AWAY, "session ended"])
      expect(manager.connection_count).to eq(0)
    end

    it "closes the connection of a session that expired" do
      connect(TestFactories.session(expires_at: Time.now - 1)[:id])

      expect(manager.close_ended_sessions).to eq(1)
      expect(websocket.closed?).to be(true)
    end

    it "keeps the connection of a session that is still valid" do
      connect(TestFactories.session[:id])

      expect(manager.close_ended_sessions).to eq(0)
      expect(websocket.closed?).to be(false)
      expect(manager.connection_count).to eq(1)
    end

    # The browser may have signed in again since: `session_revoked` would end
    # that session too, and a plain close makes the client check first
    it "doesn't tell the client that its session was revoked" do
      connect(SecureRandom.uuid)

      manager.close_ended_sessions

      expect(websocket.written).to be_empty
    end

    it "doesn't ask the database when nobody is connected" do
      allow(Session).to receive(:unexpired_ids)

      expect(manager.close_ended_sessions).to eq(0)
      expect(Session).not_to have_received(:unexpired_ids)
    end
  end

  describe "#touch_sessions" do
    let(:eight_days_ago) { Time.now - (8 * 86_400) }

    def connect(session)
      manager.register(FakeWebsocket.new, session[:user_id], session[:id], protocol_version: 3)
    end

    def last_active_at(session)
      DB[:sessions].where(id: session[:id]).get(:last_active_at)
    end

    def session_last_active(time)
      TestFactories.session.tap { |session| DB[:sessions].where(id: session[:id]).update(last_active_at: time) }
    end

    # An open app that only listens sends no requests
    it "keeps a connected device listed, so that it can be ended" do
      session = session_last_active(eight_days_ago)
      connect(session)

      manager.touch_sessions

      expect(Session.for_user(session[:user_id]).map { |listed| listed.id.to_s }).to eq([session[:id]])
      result = Auth::DeleteSession.call(session_id: session[:id], user_id: UUID.new(session[:user_id]))
      expect(result).to be_success
    end

    it "counts a session that was never active" do
      session = session_last_active(nil)
      connect(session)

      manager.touch_sessions

      expect(last_active_at(session)).to be_within(5).of(Time.now)
    end

    it "leaves a device that isn't connected alone" do
      session = session_last_active(eight_days_ago)
      connect(TestFactories.session)

      manager.touch_sessions

      expect(last_active_at(session)).to be_within(1).of(eight_days_ago)
    end

    it "doesn't write again within the activity throttle" do
      recently = Time.now - Session::ACTIVITY_THROTTLE_SECONDS + 10
      session = session_last_active(recently)
      connect(session)

      manager.touch_sessions

      expect(last_active_at(session)).to be_within(1).of(recently)
    end

    # Waiting could deadlock with a delete of several sessions, such as
    # logging out all other devices
    it "skips a session that another transaction is changing", :committed do
      changing = session_last_active(eight_days_ago)
      other = session_last_active(eight_days_ago)
      [changing, other].each { |session| connect(session) }
      writers = SyncInterleaving.new(
        change: lambda { |writer|
          DB.transaction do
            DB[:sessions].where(id: changing[:id]).update(city: "Utrecht")
            writer.pause
          end
        },
        touch: ->(_writer) { manager.touch_sessions }
      )

      writers.advance(:change)
      writers.advance(:touch)

      expect(last_active_at(other)).to be_within(5).of(Time.now)
      expect(last_active_at(changing)).to be_within(1).of(eight_days_ago)
    ensure
      writers&.finish
    end

    it "doesn't ask the database when nobody is connected" do
      allow(Session).to receive(:touch_connected)

      manager.touch_sessions

      expect(Session).not_to have_received(:touch_connected)
    end
  end

  describe "#close_all" do
    it "closes every websocket, empties the registry, and returns the count" do
      ws1 = FakeWebsocket.new
      ws2 = FakeWebsocket.new
      manager.register(ws1, SecureRandom.uuid, nil, protocol_version: 3)
      manager.register(ws2, SecureRandom.uuid, nil, protocol_version: 3)

      expect(manager.close_all).to eq(2)
      expect(ws1.closed?).to be true
      expect(ws2.closed?).to be true
      expect(manager.connection_count).to eq(0)
    end

    it "keeps closing when a connection raises" do
      ok = FakeWebsocket.new
      manager.register(BrokenWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)
      manager.register(ok, SecureRandom.uuid, nil, protocol_version: 3)

      expect { manager.close_all }.not_to raise_error
      expect(ok.closed?).to be true
      expect(manager.connection_count).to eq(0)
    end
  end

  describe "#write_to" do
    it "writes the message to the connection as JSON" do
      websocket = FakeWebsocket.new
      id = manager.register(websocket, SecureRandom.uuid, nil, protocol_version: 3)

      manager.write_to(id, { type: "sync" })

      expect(websocket.written).to eq(['{"type":"sync"}'])
    end

    it "does nothing for a connection it doesn't know" do
      expect { manager.write_to(SecureRandom.uuid, { type: "sync" }) }.not_to raise_error
    end

    # A write that fails means the socket is gone: the client reconnects
    # and resumes from the last cursor it stored
    it "forgets a connection it can't write to, saying why" do
      allow(APP_LOGGER).to receive(:error)
      allow(APP_LOGGER).to receive(:info)
      id = manager.register(BrokenWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)

      manager.write_to(id, { type: "sync" })

      expect(manager.connection_count).to eq(0)
      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to start_with("[ConnectionManager] Error writing <pull> to conn #{id}: StandardError: broken pipe\n")
      end
    end

    it "logs a failed write that has no backtrace" do
      error = StandardError.new("broken pipe")
      allow(error).to receive(:backtrace).and_return(nil)
      websocket = FakeWebsocket.new
      allow(websocket).to receive(:write).and_raise(error)
      allow(APP_LOGGER).to receive(:error)
      allow(APP_LOGGER).to receive(:info)
      id = manager.register(websocket, SecureRandom.uuid, nil, protocol_version: 3)

      manager.write_to(id, { type: "sync" })

      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to eq("[ConnectionManager] Error writing <pull> to conn #{id}: StandardError: broken pipe\n")
      end
    end
  end

  describe "#connection_count" do
    it "returns 0 when no connections are registered" do
      expect(manager.connection_count).to eq(0)
    end

    it "reflects the current number of registered connections" do
      manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)
      manager.register(FakeWebsocket.new, SecureRandom.uuid, nil, protocol_version: 3)

      expect(manager.connection_count).to eq(2)
    end
  end

  # Every read and write of the registry, under its mutex
  describe "the lock" do
    let(:lock) { manager.instance_variable_get(:@mutex) }

    before do
      guarded = Class.new(SimpleDelegator) do
        def initialize(hash, lock)
          super(hash)
          @lock = lock
        end

        def method_missing(name, ...)
          raise "registry used without its lock" unless @lock.owned?

          super
        end
      end
      %i[[] []= delete values size key?].each { |name| guarded.send(:undef_method, name) if guarded.method_defined?(name) }
      manager.instance_variable_set(:@connections, guarded.new({}, lock))
    end

    after { manager.instance_variable_set(:@connections, {}) }

    it "guards every use of the registry" do
      allow(APP_LOGGER).to receive(:info)
      allow(APP_LOGGER).to receive(:error)
      id = manager.register(FakeWebsocket.new, "user-1", "session-1", protocol_version: 3)
      manager.follow(id, "personal")
      manager.set_cursor(id, "personal", "c1")
      manager.set_client_id(id, "client-1")

      expect(manager.cursor_for(id, "personal")).to eq("c1")
      expect(manager.follows?(id, "personal")).to be(true)
      expect(manager.pullers_for("personal")).to eq([id])
      expect([manager.client_id_for(id), manager.user_id_for(id), manager.protocol_version_for(id)]).to eq(["client-1", "user-1", 3])
      expect(manager.update_last_pong(id)).to be(true)
      expect(manager.with_pull_lock(id) { :locked }).to eq(:locked)
      manager.write_to(id, { type: "sync" })
      expect(manager.ping_all(idle_timeout: 90)).to eq(0)
      expect(manager.connection_count).to eq(1)
      manager.unfollow(id, "personal")
      manager.close_sessions(["session-1"])
      second = manager.register(FakeWebsocket.new, "user-2", nil, protocol_version: 3)
      expect(manager.close_all).to eq(1)
      manager.unregister(second)
      expect(manager.connection_count).to eq(0)
    end
  end

  describe "a connection it doesn't know" do
    let(:unknown) { SecureRandom.uuid }

    it "has no cursor, client, user or protocol, and follows nothing" do
      expect([manager.cursor_for(unknown, "personal"), manager.client_id_for(unknown),
              manager.user_id_for(unknown), manager.protocol_version_for(unknown)]
            ).to eq([nil, nil, nil, nil])
      expect(manager.follows?(unknown, "personal")).to be(false)
      expect(manager.update_last_pong(unknown)).to be(false)
      expect(manager.with_pull_lock(unknown) { :ran }).to be_nil
    end

    it "is left alone by every change" do
      expect do
        manager.set_cursor(unknown, "personal", "c1")
        manager.follow(unknown, "personal")
        manager.unfollow(unknown, "personal")
        manager.set_client_id(unknown, "client-1")
        manager.unregister(unknown)
      end.not_to raise_error
      expect(manager.connection_count).to eq(0)
    end
  end

  describe "following" do
    let(:id) { manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3) }

    it "starts a scope without a cursor" do
      manager.follow(id, "personal")

      expect(manager.follows?(id, "personal")).to be(true)
      expect(manager.cursor_for(id, "personal")).to be_nil
    end

    it "keeps the cursor of a scope it already follows" do
      manager.follow(id, "personal")
      manager.set_cursor(id, "personal", "c1")

      manager.follow(id, "personal")

      expect(manager.cursor_for(id, "personal")).to eq("c1")
    end

    it "says a scope it never followed isn't followed" do
      manager.follow(id, "personal")

      expect(manager.follows?(id, "workspace:a")).to be(false)
    end

    it "lists the connections following a scope, and only those" do
      other = manager.register(FakeWebsocket.new, "user-2", nil, protocol_version: 3)
      manager.follow(id, "workspace:a")
      manager.follow(other, "workspace:b")

      expect(manager.pullers_for("workspace:a")).to eq([id])
    end
  end

  describe "registering" do
    it "keeps the user as text, and logs the connection" do
      logged = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged << block.call }

      id = manager.register(FakeWebsocket.new, 42, nil, protocol_version: 3)

      expect(manager.user_id_for(id)).to eq("42")
      expect(logged).to eq(["[ConnectionManager] User 42 connected (conn: #{id}, total: 1)", "[SyncMetrics] connect protocol=3 total=1"])
    end

    it "logs a disconnection with who it was and how many remain" do
      id = manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)
      manager.register(FakeWebsocket.new, "user-2", nil, protocol_version: 3)
      logged = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged << block.call }

      manager.unregister(id)

      expect(logged).to eq(["[ConnectionManager] User user-1 disconnected (conn: #{id}, total: 1)"])
    end

    it "keeps a connection's identity fixed" do
      connection = Websocket::ConnectionManager::Connection.new(
        id: "c", websocket: nil, user_id: "u", session_id: nil, protocol_version: 3
      )

      expect(%i[id= websocket= user_id= session_id= protocol_version= cursors= pull_lock=].select { |name| connection.respond_to?(name) }).to eq([])
    end

    it "keeps its helpers private" do
      expect(%i[fan_out send_to_connection].select { |name| manager.respond_to?(name) }).to eq([])
    end
  end

  describe "pinging" do
    before do
      allow(APP_LOGGER).to receive(:info)
      allow(APP_LOGGER).to receive(:error)
    end

    it "flushes each ping, and closes a pruned connection as idle" do
      fresh = FakeWebsocket.new
      stale = FakeWebsocket.new
      manager.register(fresh, "user-1", nil, protocol_version: 3)
      stale_id = manager.register(stale, "user-2", nil, protocol_version: 3)
      manager.instance_variable_get(:@connections)[stale_id].last_pong_at = Time.now - 120

      manager.ping_all(idle_timeout: 90)

      expect([fresh.written, fresh.flushed?]).to eq([['{"type":"ping"}'], true])
      expect(stale.close_frame).to eq([Protocol::WebSocket::Error::GOING_AWAY, "idle timeout"])
    end

    it "keeps a connection that ponged exactly at the deadline" do
      now = Time.now
      allow(Time).to receive(:now).and_return(now)
      id = manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)
      manager.instance_variable_get(:@connections)[id].last_pong_at = now - 90

      expect(manager.ping_all(idle_timeout: 90)).to eq(0)
    end

    def failing_socket(backtrace)
      error = StandardError.new("broken pipe")
      allow(error).to receive(:backtrace).and_return(backtrace)
      websocket = FakeWebsocket.new
      allow(websocket).to receive(:write).and_raise(error)
      websocket
    end

    it "logs a ping it couldn't send, with the first five frames of where" do
      logged = []
      allow(APP_LOGGER).to receive(:error) { |&block| logged << block.call }
      id = manager.register(failing_socket((1..6).map { |frame| "app.rb:#{frame}" }), "user-1", nil, protocol_version: 3)

      manager.ping_all(idle_timeout: 90)

      expect(logged).to eq(["[ConnectionManager] Error pinging conn #{id}: StandardError: broken pipe\napp.rb:1\napp.rb:2\napp.rb:3\napp.rb:4\napp.rb:5"])
    end

    it "logs a write it couldn't make, with the first five frames of where, or none" do
      logged = []
      allow(APP_LOGGER).to receive(:error) { |&block| logged << block.call }
      framed = manager.register(failing_socket((1..6).map { |frame| "app.rb:#{frame}" }), "user-1", nil, protocol_version: 3)
      bare = manager.register(failing_socket(nil), "user-2", nil, protocol_version: 3)

      manager.write_to(framed, { type: "sync" })
      manager.write_to(bare, { type: "sync" })

      expect(logged).to eq([
                             "[ConnectionManager] Error writing <pull> to conn #{framed}: StandardError: broken pipe\napp.rb:1\napp.rb:2\napp.rb:3\napp.rb:4\napp.rb:5",
                             "[ConnectionManager] Error writing <pull> to conn #{bare}: StandardError: broken pipe\n"
                           ]
                          )
    end

    it "logs nothing for a connection it doesn't know" do
      logged = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged << block.call }

      manager.unregister(SecureRandom.uuid)

      expect(logged).to eq([])
    end

    it "logs each connection it prunes" do
      logged = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged << block.call }
      id = manager.register(BrokenWebsocket.new, "user-1", nil, protocol_version: 3)

      manager.ping_all(idle_timeout: 90)

      expect(logged).to include("[ConnectionManager] Pruning stale connection #{id}")
    end

    # Async::Stop is how the worker cancels a fiber on shutdown: a ping
    # cancelled that way didn't fail, so its connection stays
    it "keeps a connection whose ping was cancelled" do
      websocket = FakeWebsocket.new
      allow(websocket).to receive(:write).and_raise(Async::Stop)
      manager.register(websocket, "user-1", nil, protocol_version: 3)

      manager.ping_all(idle_timeout: 90)

      expect(manager.connection_count).to eq(1)
    end
  end

  describe "closing" do
    before { allow(APP_LOGGER).to receive(:info) }

    it "tells a revoked session's connection, flushes, and closes it as revoked" do
      websocket = FakeWebsocket.new
      manager.register(websocket, "user-1", "session-1", protocol_version: 3)

      manager.close_sessions(["session-1"])

      expect([websocket.written, websocket.flushed?]).to eq([['{"type":"session_revoked"}'], true])
      expect(websocket.close_frame).to eq([Protocol::WebSocket::Error::GOING_AWAY, "session revoked"])
    end

    it "leaves connections without a session when asked to close none" do
      manager.register(FakeWebsocket.new, "user-1", nil, protocol_version: 3)

      manager.close_sessions([nil])

      expect(manager.connection_count).to eq(1)
    end

    it "logs what it closed for revoked sessions, and nothing when it closed none" do
      logged = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged << block.call }
      manager.close_sessions(["session-1"])
      manager.register(FakeWebsocket.new, "user-1", "session-1", protocol_version: 3)

      manager.close_sessions(["session-1"])

      expect(logged.last).to eq("[ConnectionManager] Closed 1 connection(s) for revoked sessions")
      expect(logged.grep(/Closed/).length).to eq(1)
    end

    it "logs a revocation it couldn't send" do
      logged = []
      allow(APP_LOGGER).to receive(:error) { |&block| logged << block.call }
      id = manager.register(BrokenWebsocket.new, "user-1", "session-1", protocol_version: 3)

      manager.close_sessions(["session-1"])

      expect(logged).to eq(["[ConnectionManager] Error sending session_revoked to conn #{id}: StandardError: broken pipe"])
    end

    it "leaves a connection registered when its fiber is stopped while revoking" do
      websocket = FakeWebsocket.new
      allow(websocket).to receive(:write).and_raise(Async::Stop)
      manager.register(websocket, "user-1", "session-1", protocol_version: 3)

      manager.close_sessions(["session-1"])

      expect([websocket.closed?, manager.connection_count]).to eq([false, 1])
    end

    it "leaves a connection registered when its fiber is stopped while closing" do
      websocket = FakeWebsocket.new
      allow(websocket).to receive(:close).and_raise(Async::Stop)
      manager.register(websocket, "user-1", nil, protocol_version: 3)

      manager.close_all

      expect(manager.connection_count).to eq(1)
    end

    it "closes for shutdown, saying so, and logs it" do
      logged = []
      allow(APP_LOGGER).to receive(:info) { |&block| logged << block.call }
      expect(manager.close_all).to eq(0)
      websocket = FakeWebsocket.new
      manager.register(websocket, "user-1", nil, protocol_version: 3)

      manager.close_all

      expect(websocket.close_frame).to eq([Protocol::WebSocket::Error::GOING_AWAY, "server shutting down"])
      expect(logged.grep(/for shutdown/)).to eq(["[ConnectionManager] Closed 1 connection(s) for shutdown"])
    end

    it "flushes what it writes to a connection, and lets an exception that isn't an error through" do
      websocket = FakeWebsocket.new
      id = manager.register(websocket, "user-1", nil, protocol_version: 3)
      manager.write_to(id, { type: "sync" })
      expect(websocket.flushed?).to be(true)

      allow(websocket).to receive(:write).and_raise(Async::Stop)
      Sync do
        expect { manager.write_to(id, { type: "sync" }) }.to raise_error(Async::Stop)
      end
    end
  end
end
