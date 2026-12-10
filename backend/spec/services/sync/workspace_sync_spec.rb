# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::WorkspaceSync do
  let(:workspace) { TestFactories.workspace(name: "My Workspace") }
  let(:user) { TestFactories.user }

  let(:membership) do
    row = TestFactories.workspace_membership(workspace: workspace, user: user)
    WorkspaceMembership.find(row[:id])
  end

  it "returns nothing for a workspace that is gone" do
    gone = membership
    DB[:workspaces].where(id: workspace[:id]).delete

    expect(described_class.call(membership: gone)).to eq([])
  end

  it "gives each object once, with what this member may do with it" do
    objects = described_class.call(membership: membership)

    expect(objects.map { |o| [o[:objectType], o[:id]] }.uniq.length).to eq(objects.length)
    expect(objects).to all(include(:permissions))
  end

  it "includes the workspace" do
    objects = described_class.call(membership: membership)

    ws_obj = objects.find { |o| o[:objectType] == "workspace" }
    expect(ws_obj).not_to be_nil
    expect(ws_obj[:name]).to eq("My Workspace")
  end

  it "includes members in the response" do
    objects = described_class.call(membership: membership)

    member_obj = objects.find { |o| o[:objectType] == "member" }
    expect(member_obj).not_to be_nil
    expect(member_obj[:userId]).to eq(user[:id].to_s)
  end

  it "includes events in the response" do
    TestFactories.event(workspace: workspace, user: user, name: "Birthday Party")

    objects = described_class.call(membership: membership)

    event_obj = objects.find { |o| o[:objectType] == "event" }
    expect(event_obj).not_to be_nil
    expect(event_obj[:name]).to eq("Birthday Party")
  end

  # Behavioral guard for the registry-driven dispatch: every
  # workspace-audience type in ObjectRegistry must reach its model's
  # changed_since. Catches
  # a new type being added without WorkspaceSync picking it up, which would
  # otherwise only surface at runtime on a full sync of that type.
  it "iterates every workspace-audience registered type via ObjectRegistry::TYPES" do
    called_keys = []
    ObjectRegistry::TYPES.each do |entry|
      next unless entry.workspace_audience?

      model = Object.const_get(entry.model)
      allow(model).to receive(:changed_since).and_wrap_original do |orig, *args|
        called_keys << entry.key
        orig.call(*args)
      end
    end

    described_class.call(membership: membership)

    expected = ObjectRegistry::TYPES.select(&:workspace_audience?).map(&:key)
    missing = expected - called_keys
    expect(missing).to be_empty, "WorkspaceSync skipped registry entries: #{missing.inspect}"
  end

  it "skips user-audience registered types (they ride a per-user broadcast path)" do
    # User-audience models (e.g. Notification) deliberately don't implement
    # `changed_since(workspace_id, ...)` — they aren't owned by a workspace.
    # If WorkspaceSync ever forgets to filter by audience, the iteration will
    # raise NoMethodError. Asserting "doesn't blow up" is the regression test.
    user_audience_entries = ObjectRegistry::TYPES.select(&:user_audience?)
    expect(user_audience_entries).not_to be_empty, "no user-audience entries to assert against"

    expect { described_class.call(membership: membership) }.not_to raise_error
  end
end
