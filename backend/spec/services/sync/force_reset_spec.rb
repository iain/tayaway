# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::ForceReset do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user)
  end

  def cursor_for(scope)
    Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:to]
  end

  def reset?(scope, cursor)
    Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:reset]
  end

  it "[SYNC-G-805] makes a workspace's clients reset on their next sync" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)

    expect(described_class.workspace(workspace[:id])).to eq([scope])
    expect(reset?(scope, cursor)).to be(true)
  end

  it "[SYNC-G-805] makes one user's clients reset, in their own scope and their workspaces" do
    own = "user:#{user[:id]}"
    shared = "workspace:#{workspace[:id]}"
    cursors = { own => cursor_for(own), shared => cursor_for(shared) }

    expect(described_class.user(user[:id])).to eq([own, shared])
    expect(cursors.map { |scope, cursor| reset?(scope, cursor) }).to eq([true, true])
  end

  it "[SYNC-G-1108] resets a client once: the cursor its reset gave pulls normally" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)
    described_class.everyone

    reset = Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value!

    expect(reset[:reset]).to be(true)
    expect(reset?(scope, reset[:to])).to be(false)
  end

  it "makes every client reset" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)

    expect(described_class.everyone).to include(scope)
    expect(reset?(scope, cursor)).to be(true)
  end

  it "leaves other scopes alone" do
    other = TestFactories.workspace
    TestFactories.workspace_membership(workspace: other, user: user)
    scope = "workspace:#{other[:id]}"
    cursor = cursor_for(scope)

    described_class.workspace(workspace[:id])

    expect(reset?(scope, cursor)).to be(false)
  end

  it "leaves the workspaces of other users alone" do
    other = TestFactories.workspace
    scope = "workspace:#{other[:id]}"
    TestFactories.workspace_membership(workspace: other, user: TestFactories.user)

    expect(described_class.user(user[:id])).not_to include(scope)
  end

  it "pokes each scope it reset, so connected clients pull now" do
    allow(DB).to receive(:notify).and_call_original

    scopes = described_class.user(user[:id])

    scopes.each do |scope|
      expect(DB).to have_received(:notify).with(Websocket::SyncPoker::CHANNEL, payload: scope)
    end
  end
end
