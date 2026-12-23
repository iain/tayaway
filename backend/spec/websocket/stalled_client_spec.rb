# frozen_string_literal: true

require "spec_helper"
require "socket"

# A client that stops reading (a suspended phone, a dead network) fills its
# socket's send buffer, after which any write to it blocks. On real sockets,
# because the blocking comes from io-stream's lock and the kernel together,
# and on TCP like production: Linux wakes blocked writers differently on
# UNIX sockets.
RSpec.describe "A WebSocket client that stops reading" do
  let(:manager) { Websocket::ConnectionManager.instance }
  # More than the send and receive buffers of a socket pair hold
  let(:large) { { type: "sync", data: "x" * 20_000_000 } }
  let(:clients) { [] }
  let(:servers) { [] }

  before do
    manager.instance_variable_get(:@connections).clear
  end

  # Runs in a reactor, and fails instead of hanging when something blocks.
  # The block gets its own fiber: a timeout raised in it could be swallowed,
  # as closing a websocket does. The limit is generous, because it includes
  # the setup, but under WRITE_TIMEOUT: waiting for a stuck write must fail.
  def in_reactor
    Sync do |task|
      body = task.async { |child| yield child }
      task.with_timeout(20) { body.wait }
    ensure
      body&.stop
      (clients + servers).each(&:close)
    end
  end

  def connect(session_id: nil)
    listener = TCPServer.new("127.0.0.1", 0)
    client = TCPSocket.new("127.0.0.1", listener.local_address.ip_port)
    server = listener.accept
    listener.close
    clients << client
    servers << server
    stream = IO::Stream::Buffered.wrap(server)
    websocket = Async::WebSocket::Connection.new(Protocol::WebSocket::Framer.new(stream))
    id = manager.register(websocket, SecureRandom.uuid, session_id, protocol_version: 3)
    [id, client]
  end

  # A client with a large message half sent to it
  def connect_stalled(task, **)
    id, client = connect(**)
    task.async { manager.write_to(id, large) }
    # Until the buffers are full and the write blocks
    sleep(0.05)
    [id, client]
  end

  def received(client)
    Protocol::WebSocket::Framer.new(IO::Stream::Buffered.wrap(client)).read_frame.unpack
  end

  it "doesn't keep the others from their pings" do
    stub_const("Websocket::WRITE_TIMEOUT", 2)
    in_reactor do |task|
      connect_stalled(task)
      _, healthy = connect

      pruned = manager.ping_all(idle_timeout: 90)

      expect(pruned).to eq(1)
      expect(manager.connection_count).to eq(1)
      expect(received(healthy)).to eq({ type: "ping" }.to_json)
    end
  end

  it "doesn't keep the others from their changes, however many there are" do
    scope = "workspace:#{SecureRandom.uuid}"
    version = 0
    allow(Sync::Pull).to receive(:call) do
      version += 1
      Success({ type: "sync", scope: scope, to: "v#{version}", reset: true, resetCause: "none", objects: [], deleted: [] })
    end
    in_reactor do |task|
      stalled = Array.new(5) { connect_stalled(task).first }
      id, healthy = connect
      [*stalled, id].each { |connection_id| manager.follow(connection_id, scope) }

      framer = Protocol::WebSocket::Framer.new(IO::Stream::Buffered.wrap(healthy))
      # The second time, the first message to the stuck clients still waits
      2.times do
        task.async { Websocket::SyncPoker.deliver(scope, manager) }

        expect(JSON.parse(framer.read_frame.unpack)).to include("type" => "sync", "scope" => scope)
      end
    end
  end

  it "doesn't hold up pruning once it is stale" do
    stub_const("Websocket::CLOSE_TIMEOUT", 0.2)
    in_reactor do |task|
      id, = connect_stalled(task)
      manager.instance_variable_get(:@connections)[id].last_pong_at = Time.now - 120

      expect(manager.ping_all(idle_timeout: 90)).to eq(1)
      expect(manager.connection_count).to eq(0)
    end
  end

  it "doesn't keep stale clients connected while its ping waits" do
    in_reactor do |task|
      connect_stalled(task)
      id, stale = connect
      manager.instance_variable_get(:@connections)[id].last_pong_at = Time.now - 120

      task.async { manager.ping_all(idle_timeout: 90) }

      expect(received(stale)).to eq([Protocol::WebSocket::Error::GOING_AWAY, "idle timeout"])
    end
  end

  it "doesn't hold up revoking its session" do
    stub_const("Websocket::CLOSE_TIMEOUT", 0.2)
    in_reactor do |task|
      connect_stalled(task, session_id: "revoked")
      _, healthy = connect(session_id: "revoked")

      manager.close_sessions(["revoked"])

      expect(received(healthy)).to eq({ type: "session_revoked" }.to_json)
      expect(manager.connection_count).to eq(0)
    end
  end

  # The worker is killed 10 seconds after it is told to stop
  it "doesn't hold up a shutdown, however many there are" do
    stub_const("Websocket::CLOSE_TIMEOUT", 1)
    in_reactor do |task|
      4.times { connect_stalled(task) }

      # Only the closing is timed: a slow machine needs seconds to connect them
      started_at = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      closed = manager.close_all
      duration = Process.clock_gettime(Process::CLOCK_MONOTONIC) - started_at

      expect(closed).to eq(4)
      expect(manager.connection_count).to eq(0)
      # All at once: one after another takes 4 seconds
      expect(duration).to be_between(0.9, 3)
    end
  end

  it "is disconnected, so a half-sent message is never followed by another" do
    stub_const("Websocket::WRITE_TIMEOUT", 0.2)
    in_reactor do
      id, client = connect

      manager.write_to(id, large)

      expect(manager.connection_count).to eq(0)
      expect(client.read.bytesize).to be < 20_000_000
    end
  end

  it "keeps a slow client that is still reading" do
    stub_const("Websocket::WRITE_TIMEOUT", 10)
    in_reactor do |task|
      _, client = connect_stalled(task)
      ping = task.async { manager.ping_all(idle_timeout: 90) }

      sleep(0.5)
      framer = Protocol::WebSocket::Framer.new(IO::Stream::Buffered.wrap(client))

      expect(framer.read_frame.unpack).to eq(large.to_json)
      expect(framer.read_frame.unpack).to eq({ type: "ping" }.to_json)
      expect(ping.wait).to eq(0)
      expect(manager.connection_count).to eq(1)
    end
  end

  it "stays connected once its message is sent, however long ago" do
    stub_const("Websocket::WRITE_TIMEOUT", 0.1)
    in_reactor do
      id, client = connect
      manager.write_to(id, { type: "sync" })

      sleep(0.3)
      manager.write_to(id, { type: "sync" })

      expect(manager.connection_count).to eq(1)
      expect(received(client)).to eq({ type: "sync" }.to_json)
    end
  end

  it "is logged when it is dropped" do
    stub_const("Websocket::WRITE_TIMEOUT", 0.1)
    logged = []
    allow(APP_LOGGER).to receive(:warn) { |&block| logged << block.call }
    in_reactor do
      id, = connect

      manager.write_to(id, large)
    end

    expect(logged).to eq(["[WebSocket] Dropping a connection that took over 0.1s to write to"])
  end

  it "may already be gone when its time is up" do
    in_reactor do |task|
      websocket = manager.instance_variable_get(:@connections)[connect.first].websocket
      servers.last.close
      allow(websocket).to receive(:write) { sleep(0.2) }
      allow(Console).to receive(:warn)

      Websocket.send_message(websocket, "late", timeout: 0.1)

      expect(task.children.to_a).to be_empty
      expect(Console).not_to have_received(:warn)
    end
  end

  it "gets 30 seconds for a message, and 2 to be closed" do
    expect([Websocket::WRITE_TIMEOUT, Websocket::CLOSE_TIMEOUT]).to eq([30, 2])
  end

  it "tells a client that does read why it is being closed" do
    in_reactor do
      _, client = connect

      manager.close_all

      expect(received(client)).to eq([Protocol::WebSocket::Error::GOING_AWAY, "server shutting down"])
    end
  end
end
