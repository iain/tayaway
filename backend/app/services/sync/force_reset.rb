# frozen_string_literal: true

module Sync
  # Makes clients reset on their next sync (SYNC-G-805), for example after
  # fixing a bug that left bad data on clients: rotating a scope's epoch
  # invalidates every cursor for it, and the poke makes connected clients
  # pull, and so reset, now. Pending work is kept (SYNC-G-801).
  #
  #   Sync::ForceReset.call(workspace_id: id)  # one workspace's clients
  #   Sync::ForceReset.call(user_id: id)       # one user's: their own scope
  #                                            # and their workspaces
  #   Sync::ForceReset.call(all: true)         # everyone
  #
  # Run from the console; returns the scopes it reset.
  module ForceReset
    class << self
      def call(workspace_id: nil, user_id: nil, all: false)
        scopes = scopes_for(workspace_id, user_id, all)
        DB.transaction do
          DB[:sync_scopes].where(scope: scopes).update(epoch: Sequel.function(:gen_random_uuid))
          scopes.each { |scope| DB.notify(Websocket::SyncPoker::CHANNEL, payload: scope) }
        end
        scopes
      end

      private

      def scopes_for(workspace_id, user_id, all)
        if all
          DB[:sync_scopes].select_map(:scope)
        elsif user_id
          workspaces = DB[:workspace_memberships].where(user_id: user_id).select_map(:workspace_id)
          ["user:#{user_id}"] + workspaces.map { |id| "workspace:#{id}" }
        elsif workspace_id
          ["workspace:#{workspace_id}"]
        else
          []
        end
      end
    end
  end
end
