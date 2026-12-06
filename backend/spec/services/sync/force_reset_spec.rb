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
    Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false).value![:to]
  end

  def reset?(scope, cursor)
    Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false).value![:reset]
  end

  it "[SYNC-G-805] makes a workspace's clients reset on their next sync" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)

    described_class.call(workspace_id: workspace[:id])

    expect(reset?(scope, cursor)).to be(true)
  end

  it "[SYNC-G-805] makes one user's clients reset, in their own scope and their workspaces" do
    own = "user:#{user[:id]}"
    shared = "workspace:#{workspace[:id]}"
    cursors = { own => cursor_for(own), shared => cursor_for(shared) }

    described_class.call(user_id: user[:id])

    expect(cursors.map { |scope, cursor| reset?(scope, cursor) }).to eq([true, true])
  end

  it "makes every client reset" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)

    described_class.call(all: true)

    expect(reset?(scope, cursor)).to be(true)
  end

  it "leaves other scopes alone" do
    other = TestFactories.workspace
    TestFactories.workspace_membership(workspace: other, user: user)
    scope = "workspace:#{other[:id]}"
    cursor = cursor_for(scope)

    described_class.call(workspace_id: workspace[:id])

    expect(reset?(scope, cursor)).to be(false)
  end
end
