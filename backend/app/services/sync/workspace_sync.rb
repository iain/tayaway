# frozen_string_literal: true

module Sync
  # Everything in a workspace that a member may see: the snapshot behind a
  # reset (Sync::Pull) and behind a checksum. Changes since a cursor come
  # from the change log (Sync::ChangeLog), not from here.
  #
  # @example
  #   Sync::WorkspaceSync.call(workspace_id: "uuid", membership: membership)
  module WorkspaceSync
    class << self
      def call(workspace_id:, membership: nil)
        workspace = Workspace.find(workspace_id)
        return { workspaceId: workspace_id.to_s, objects: [] } unless workspace

        pool = if membership
                 PoolSerializer.new(membership: membership)
               else
                 PoolSerializer.new(workspace_id: workspace_id)
               end
        pool.add(:workspace, [workspace])

        ObjectRegistry::TYPES.each do |entry|
          next if entry.key == "workspace" # already added
          next if entry.key == "member"    # added below with all memberships
          next unless entry.workspace_audience? # user-audience types are in the user's own scope

          items = Object.const_get(entry.model).changed_since(workspace_id, Time.at(0))
          pool.add(entry.key, items) if items.any?
        end

        pool.add(:member, WorkspaceMembership.for_workspace(workspace_id))

        { workspaceId: workspace_id.to_s, objects: pool.to_a }
      end
    end
  end
end
