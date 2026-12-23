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
  #   Sync::ForceReset.protocol(3)    # the clients that last connected
  #                                   # with protocol version 3
  #
  # A version reset is per client, not per scope (Sync::Pull): it is due for
  # every tab whose last full sync was before it.
  #
  # Run from the console; each returns the scopes it reset, except
  # protocol, which returns the clients.
  module ForceReset
    class << self
      def workspace(workspace_id)
        reset([Scope.workspace(workspace_id)])
      end

      def user(user_id)
        reset(scopes_of(user_id))
      end

      def everyone
        reset(DB[:sync_scopes].select_map(:scope))
      end

      # The clients that last connected with this protocol version reset each
      # scope they sync, the next time they pull it; other clients of the same
      # users are left alone
      def protocol(version)
        clients = DB[:sync_clients].where(protocol_version: version).as_hash(:client_id, :user_id)
        # By the clock that times the full syncs it is compared with
        now = Time.now
        due = clients.flat_map do |client_id, user_id|
          scopes_of(user_id).product([client_id], [now])
        end
        # Clients that had an earlier reset are due again
        DB[:sync_client_resets].where(client_id: clients.keys).delete
        DB[:sync_client_resets].import(%i[scope client_id created_at], due)
        # evilution:equivalent: scopes are Strings, and due isn't used again
        poke(due.map(&:first).uniq)
        clients.keys
      end

      # evilution:equivalent: visibility only
      private

      def scopes_of(user_id)
        workspace_ids = DB[:workspace_memberships].where(user_id: user_id).select_map(:workspace_id)
        # evilution:equivalent: scopes are strings, and select_map's array is fresh
        workspace_scopes = workspace_ids.map do |id|
          Scope.workspace(id)
        end
        [Scope.user(user_id)] + workspace_scopes
      end

      # Each poke goes out once the epoch change is committed, so a client
      # it wakes reads the new epoch
      def reset(scopes)
        DB[:sync_scopes].where(scope: scopes).update(epoch: Sequel.function(:gen_random_uuid))
        poke(scopes)
      end

      # Returns the scopes
      def poke(scopes)
        # evilution:equivalent: the order clients are poked in is immaterial
        scopes.each do |scope|
          DB.notify(Websocket::SyncPoker::CHANNEL, payload: scope)
        end
      end
    end
  end
end
