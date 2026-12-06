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

  def seen_request(values)
    base = { objectType: "member", objectId: membership[:id], values: values }
    Struct.new(:env).new({ SyncOverwrites::HEADER => URI.encode_www_form_component(base.to_json) })
  end

  def change_role(by, role, seen:)
    seen_state = described_class.before(seen_request({ role: seen }), User.find(by[:id]))
    DB[:workspace_memberships].where(id: membership[:id]).update(role: role)
    described_class.report(seen_state, User.find(by[:id]))
  end

  # SYNC-G-604: the likely cause of a rejection is whoever set the value
  # the rejected change didn't see
  it "names the user who set the value a rejected change didn't see" do
    change_role(workspace_author, "member", seen: "admin")
    change_role(user_scope_author, "admin", seen: "member")

    seen = described_class.before(seen_request({ role: "member" }), User.find(me[:id]))

    expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to eq("User scope author")
  end

  it "names nobody when the value was set outside a tracked update" do
    change_role(workspace_author, "member", seen: "admin")
    DB[:workspace_memberships].where(id: membership[:id]).update(role: "admin")

    seen = described_class.before(seen_request({ role: "member" }), User.find(me[:id]))

    expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to be_nil
  end
end
