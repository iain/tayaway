# frozen_string_literal: true

module Sync
  # Makes clients reset on their next sync (SYNC-G-805), for example after
  # fixing a bug that left bad data on clients: rotating a scope's epoch
  # invalidates every cursor for it, and the poke makes connected clients
  # pull, and so reset, now. Pending work is kept (SYNC-G-801).
  #
  #   Sync::ForceReset.workspace(id)  # one workspace's clients
  #   Sync::ForceReset.user(id)       # one user's: their own scope and
  #                                   # their workspaces
  #   Sync::ForceReset.everyone
  #
  # Run from the console; each returns the scopes it reset.
  module ForceReset
    class << self
      def workspace(workspace_id)
        reset(["workspace:#{workspace_id}"])
      end

      def user(user_id)
        workspace_ids = DB[:workspace_memberships].where(user_id: user_id).select_map(:workspace_id)
        # evilution:equivalent: scopes are strings, and select_map's array is fresh
        workspace_scopes = workspace_ids.map do |id|
          "workspace:#{id}"
        end
        reset(["user:#{user_id}"] + workspace_scopes)
      end

      def everyone
        reset(DB[:sync_scopes].select_map(:scope))
      end

      # evilution:equivalent: visibility only
      private

      # Each poke goes out once the epoch change is committed, so a client
      # it wakes reads the new epoch
      def reset(scopes)
        DB[:sync_scopes].where(scope: scopes).update(epoch: Sequel.function(:gen_random_uuid))
        # Returns the scopes
        # evilution:equivalent: the order clients are poked in is immaterial
        scopes.each do |scope|
          DB.notify(Websocket::SyncPoker::CHANNEL, payload: scope)
        end
      end
    end
  end
end
