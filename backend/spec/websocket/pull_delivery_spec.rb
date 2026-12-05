# frozen_string_literal: true

require "spec_helper"

# Protocol 3 connections follow scopes by cursor (doc/sync/protocol-
# redesign.md, section 2) instead of receiving broadcasts.
RSpec.describe Websocket::PullDelivery do
  let(:manager) { Websocket::ConnectionManager.instance }
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:scope) { "workspace:#{workspace[:id]}" }
  let(:socket) { flushable_socket }
  let!(:connection_id) { manager.register(socket, user[:id], nil, protocol_version: 3) }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user)
  end

  after { manager.unregister(connection_id) }

  def flushable_socket
    Class.new do
      attr_reader :written

      def initialize = @written = []
      def write(message) = @written << JSON.parse(message, symbolize_names: true)
      def flush = nil
      def close(*) = nil
    end.new
  end

  it "answers a pull with the scope's changes and remembers the cursor it sent" do
    described_class.call(manager, connection_id, scope, cursor: nil)

    message = socket.written.last
    expect(message).to include(type: "sync", scope: scope, reset: true)
    expect(manager.cursor_for(connection_id, scope)).to eq(message[:to])
  end

  describe "[SYNC-G-204] a first load" do
    it "sends the core of the workspace first, then the rest with the cursor" do
      list = TestFactories.task_list(workspace: workspace, user: user)

      described_class.call(manager, connection_id, scope, cursor: nil, first_load: true)

      first, second = socket.written.last(2)
      expect(first).to include(reset: true, complete: false, to: nil)
      expect(first[:objects].map { |o| o[:objectType] }.uniq).to contain_exactly("workspace", "member")
      expect(first[:completeTypes]).to include("workspace", "member", "event")
      expect(second).to include(reset: false, complete: true, from: nil)
      expect(second[:objects].map { |o| o[:id] }).to include(list[:id].to_s)
      expect(manager.cursor_for(connection_id, scope)).to eq(second[:to])
    end

    it "[SYNC-G-204] puts the event a deep link points at into the first part, with its children" do
      event = TestFactories.event(workspace: workspace, user: user)
      roster = TestFactories.chore_roster(event: event, user: user)
      other_event = TestFactories.event(workspace: workspace, user: user)
      TestFactories.chore_roster(event: other_event, user: user)

      described_class.call(manager, connection_id, scope, cursor: nil, first_load: true, focus_event_id: event[:id])

      first = socket.written.last(2).first
      rosters = first[:objects].select { |o| o[:objectType] == "choreRoster" }.map { |o| o[:id] }
      expect(rosters).to eq([roster[:id].to_s])
    end

    it "sends a reset of a scope the client already holds in one message" do
      described_class.call(manager, connection_id, scope, cursor: nil)

      expect(socket.written.last).to include(reset: true, complete: true)
    end
  end

  it "[SYNC-G-1101] logs each catch-up's size and time" do
    lines = []
    allow(APP_LOGGER).to receive(:info) { |&block| lines << block&.call }

    described_class.call(manager, connection_id, scope, cursor: nil)

    expect(lines).to include(match(/\[SyncMetrics\] pull scope=workspace trigger=client reset=true objects=\d+ deleted=0 ms=\d+/))
  end

  it "brings a following connection up to date when its scope changes" do
    described_class.call(manager, connection_id, scope, cursor: nil)
    list = TestFactories.task_list(workspace: workspace, user: user)

    Websocket::SyncPoker.deliver(scope, manager)

    expect(socket.written.last[:objects].map { |o| o[:id] }).to include(list[:id].to_s)
  end

  it "[SYNC-G-312] chains each message to the one before it" do
    described_class.call(manager, connection_id, scope, cursor: nil)
    TestFactories.task_list(workspace: workspace, user: user)
    Websocket::SyncPoker.deliver(scope, manager)

    first, second = socket.written.last(2)
    expect(second[:from]).to eq(first[:to])
  end

  # A change that commits while the connection's first pull is running is
  # missing from that pull's answer; its poke must still reach the
  # connection once the pull has stored its cursor.
  it "follows a scope from the moment its pull starts" do
    allow(Sync::Pull).to receive(:call).and_wrap_original do |original, **args|
      expect(manager.pullers_for(scope)).to include(connection_id)
      original.call(**args)
    end

    described_class.call(manager, connection_id, scope, cursor: nil)
  end

  it "stops following a scope it may not follow" do
    other = "workspace:#{TestFactories.workspace[:id]}"

    described_class.call(manager, connection_id, other, cursor: nil)

    expect(manager.pullers_for(other)).to be_empty
  end

  # A poke can pick the connection just before the client unfollows
  it "drops a poke for a scope the connection no longer follows" do
    described_class.call(manager, connection_id, scope, cursor: nil)
    manager.unfollow(connection_id, scope)

    expect { described_class.call(manager, connection_id, scope) }.not_to(change { socket.written.size })
    expect(manager.pullers_for(scope)).to be_empty
  end

  it "sends nothing for a poke that brings nothing new" do
    described_class.call(manager, connection_id, scope, cursor: nil)

    expect { Websocket::SyncPoker.deliver(scope, manager) }.not_to(change { socket.written.size })
  end

  it "only pokes connections that follow the scope" do
    other = TestFactories.workspace
    TestFactories.workspace_membership(workspace: other, user: user)
    described_class.call(manager, connection_id, "workspace:#{other[:id]}", cursor: nil)

    expect { Websocket::SyncPoker.deliver(scope, manager) }.not_to(change { socket.written.size })
  end

  it "reports a scope the user may not follow" do
    other = TestFactories.workspace

    described_class.call(manager, connection_id, "workspace:#{other[:id]}", cursor: nil)

    expect(socket.written.last).to include(type: "sync_error", scope: "workspace:#{other[:id]}")
  end

  it "[SYNC-G-304] leaves protocol 3 connections out of broadcasts" do
    manager.subscribe(connection_id, Topic.workspace(workspace[:id]))

    manager.broadcast(Topic.workspace(workspace[:id]), { type: "broadcast" })

    expect(socket.written).to be_empty
  end

  it "[SYNC-G-403] tells a connection which of its client's mutations a poke includes" do
    client_id = SecureRandom.uuid
    Websocket::MessageHandler.handle(socket, connection_id, user[:id],
                                     { type: "pull", scope: scope, cursor: nil, clientId: client_id }.to_json
    )
    DB.run("SET LOCAL sync.client_id = '#{client_id}'")
    DB.run("SET LOCAL sync.mutation_id = '9'")
    TestFactories.task_list(workspace: workspace, user: user)

    Websocket::SyncPoker.deliver(scope, manager)

    expect(socket.written.last[:confirmedMutations]).to eq([9])
  end

  describe "the pull message" do
    it "[SYNC-G-204] passes a first load and its deep link on" do
      event = TestFactories.event(workspace: workspace, user: user)
      roster = TestFactories.chore_roster(event: event, user: user)

      Websocket::MessageHandler.handle(
        socket, connection_id, user[:id],
        { type: "pull", scope: scope, cursor: nil, firstLoad: true, focusEventId: event[:id] }.to_json
      )

      first = socket.written.last(2).first
      expect(first).to include(complete: false)
      expect(first[:objects].map { |o| o[:id] }).to include(roster[:id].to_s)
    end

    it "is answered through the connection" do
      Websocket::MessageHandler.handle(socket, connection_id, user[:id], { type: "pull", scope: scope, cursor: nil }.to_json)

      expect(socket.written.last).to include(type: "sync", scope: scope)
    end
  end
end
