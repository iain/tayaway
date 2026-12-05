# frozen_string_literal: true

require "spec_helper"

RSpec.describe SyncOverwrites do
  let(:workspace) { TestFactories.workspace }
  let(:me) { TestFactories.user }
  let(:workspace_author) { TestFactories.user(name: "Workspace author") }
  let(:user_scope_author) { TestFactories.user(name: "User scope author") }
  let(:membership) { TestFactories.workspace_membership(workspace: workspace, user: me, role: "admin") }

  before do
    TestFactories.workspace_membership(workspace: workspace, user: workspace_author, role: "member")
    TestFactories.workspace_membership(workspace: workspace, user: user_scope_author, role: "member")
    membership
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
  end

  def client_of(user)
    SecureRandom.uuid.tap { |id| DB[:sync_clients].insert(client_id: id, user_id: user[:id]) }
  end

  def log_change(scope, seq, client_id)
    DB[:sync_changes].insert(scope: scope, seq: seq, object_type: "member", object_id: membership[:id],
                             op: "upsert", client_id: client_id
    )
  end

  # Numbers count per scope: a member row is logged in its workspace's scope
  # and its user's, so a high number in one says nothing about the other
  it "finds the last author within the object's workspace scope" do
    log_change("workspace:#{workspace[:id]}", 1_000, client_of(workspace_author))
    log_change("user:#{me[:id]}", 1_001, client_of(user_scope_author))
    log_change("workspace:#{workspace[:id]}", 1_002, client_of(user_scope_author))
    log_change("user:#{me[:id]}", 5_000, client_of(workspace_author))
    base = { objectType: "member", objectId: membership[:id], values: { role: "member" } }
    request = Struct.new(:env).new({ SyncOverwrites::HEADER => URI.encode_www_form_component(base.to_json) })
    seen = described_class.before(request, User.find(me[:id]))

    expect(described_class.conflict_author_name(seen, User.find(me[:id]), SecureRandom.uuid))
      .to eq("User scope author")
  end
end
