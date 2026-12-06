# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Pull do
  before { DB.run("SET CONSTRAINTS ALL IMMEDIATE") }

  # Each run makes its own workspace: the savepoint rolls back a memoised one
  def pull(scope, cursor, viewer)
    described_class.call(scope: scope, cursor: cursor, user_id: viewer[:id]).value!
  end

  def keyed(objects)
    objects.to_h { |object| [[object[:objectType], object[:id]], object] }
  end

  # What a client holds per scope after a reset: its cursor and its objects
  def reset_client(scopes, viewer)
    scopes.to_h do |scope|
      message = pull(scope, nil, viewer)
      [scope, { cursor: message[:to], objects: keyed(message[:objects]) }]
    end
  end

  def caught_up(client, scope, viewer)
    message = pull(scope, client[scope][:cursor], viewer)
    state = client[scope][:objects].merge(keyed(message[:objects]))
    message[:deleted].each { |deletion| state.delete([deletion[:objectType], deletion[:id]]) }
    state
  end

  it "[SYNC-G-315 property] catching up from any earlier cursor reaches what a reset loads" do
    roles = Pbt.constant_from("owner", "admin", "member")
    SyncProperty.assert(Pbt.tuple(roles, SyncHistory.steps)) do |role, steps|
      workspace = TestFactories.workspace
      viewer = TestFactories.user
      TestFactories.workspace_membership(workspace: workspace, user: viewer, role: role)
      scopes = ["workspace:#{workspace[:id]}", "user:#{viewer[:id]}"]
      history = SyncHistory.new(workspace: workspace, viewer: viewer)
      history.seed
      clients = [reset_client(scopes, viewer)]
      steps.each do |step|
        if step[0] == :client_syncs
          clients << reset_client(scopes, viewer)
        else
          history.run(step)
        end
      end

      fresh = reset_client(scopes, viewer)
      clients.each do |client|
        scopes.each { |scope| expect(caught_up(client, scope, viewer)).to eq(fresh[scope][:objects]) }
      end
    end
  end
end
