# frozen_string_literal: true

module Sync
  # Brings a client's copy of one scope up to date from its cursor (doc/sync/
  # protocol-redesign.md, section 2). The answer to a `pull` message, to a
  # poke, and to a reconnect alike: live updates and catch-up are the same
  # query (SYNC-G-304).
  #
  # A cursor that can't be brought up to date (reset_cause says why) gets
  # everything instead, marked `reset` (SYNC-G-309).
  module Pull
    FULL_SYNC_INTERVAL = 24 * 60 * 60
    # Spreads the periodic full syncs of clients that synced together
    FULL_SYNC_JITTER = 2 * 60 * 60

    class << self
      # client_id: the requesting client's, to list which of its mutations
      # the answer includes (their confirmation, SYNC-G-403)
      # verify: also send a checksum of the scope's state at the new cursor,
      # for the client to compare with its own (SYNC-G-313). It costs a full
      # read of the scope, so clients ask rarely.
      def call(scope:, cursor:, user_id:, client_id:, verify:, now:)
        # evilution:equivalent: a chain starts from Success() by convention
        Success()
          .bind { authorize(scope, user_id) }
          .bind do |membership|
            requester = { client_id: client_id, user_id: user_id }
            Success(read(scope, cursor, membership, requester, now, verify))
          end
      end

      # evilution:equivalent: nothing outside calls these
      private

      # Returns the viewer's membership for a workspace scope, nil for the
      # user's own scope.
      def authorize(scope, user_id)
        if scope == Scope.user(user_id)
          # evilution:equivalent: false reads as no membership, as nil does
          Success(nil)
        else
          membership = workspace_membership(scope, user_id)
          if membership
            Success(membership)
          else
            Failure(ServiceError.forbidden("Not allowed to sync #{scope}"))
          end
        end
      end

      def workspace_membership(scope, user_id)
        workspace_id = Scope.workspace_id(scope)
        WorkspaceMembership.find_by_workspace_and_user(workspace_id, user_id)
      end

      def read(scope, cursor, membership, requester, now, verify)
        DB[:sync_scopes].insert_conflict.insert(scope: scope)
        DB.transaction(isolation: :repeatable) do
          state = DB[:sync_scopes].where(scope: scope).first
          fields = Cursor.decode(cursor)
          cause = if cursor && fields.nil?
                    # Such as one of an earlier Cursor::VERSION
                    "unreadable"
                  else
                    reset_cause(fields, scope, state, membership, now, requester.fetch(:client_id))
                  end
          message = if cause.nil?
                      partial(scope, cursor, fields, state.fetch(:seq), membership, requester.fetch(:client_id), now)
                    else
                      # evilution:equivalent: the message is a fresh hash
                      full(scope, cursor, state, membership, now)
                        .merge(resetCause: cause, confirmedUpTo: processed_up_to(**requester))
                    end
          message[:checksum] = checksum(scope, message, membership) if verify
          message
        end
      end

      # Of the scope's objects as the divergence check compares them
      # (SYNC-G-313). A reset already holds them all.
      def checksum(scope, message, membership)
        objects = if message.fetch(:reset)
                    message.fetch(:objects)
                  else
                    snapshot(scope, membership)
                  end
        compared = objects.reject do |object|
          ObjectRegistry::BY_CLIENT_TYPE.fetch(object.fetch(:objectType)).windowed
        end
        Checksum.of(compared)
      end

      def snapshot(scope, membership)
        if membership
          WorkspaceSync.call(membership: membership)
        else
          PersonalSync.call(user_id: Scope.user_id(scope))
        end
      end

      # Why a cursor can't be brought up to date, for operators (SYNC-G-1101);
      # nil when it can
      def reset_cause(fields, scope, state, membership, now, client_id)
        if fields.nil?
          "none"
        # evilution:equivalent: scopes are Strings
        elsif fields.scope != scope
          "scope"
        # evilution:equivalent: epochs are Strings
        elsif fields.epoch != state.fetch(:epoch)
          "epoch"
        elsif fields.seq < state.fetch(:horizon)
          "horizon"
        elsif fields.seq > state.fetch(:seq)
          "ahead"
        # evilution:equivalent: digests are Strings
        elsif fields.policies != Cursor::POLICY_DIGEST
          "policies"
        # evilution:equivalent: roles are Strings
        elsif fields.role != membership&.role
          "role"
        elsif now >= fields.full_due_at
          "due"
        elsif forced_reset_since?(fields.full_at, client_id)
          "client"
        end
      end

      # Whether ForceReset.protocol selected this client, for all its scopes,
      # after its last full sync. That stays so for any older cursor: one whose
      # reset answer was lost, or another tab's, as the tabs of a browser share
      # a client id.
      def forced_reset_since?(full_at, client_id)
        UUID::REGEX.match?(client_id) &&
          DB[:sync_clients].where(client_id: client_id).where { reset_at > full_at }.any?
      end

      def partial(scope, cursor, fields, to, membership, client_id, now)
        changes = ChangeLog.catch_up(scope: scope, after: fields.seq, to: to, membership: membership)
        message(
          scope: scope, from: cursor, reset: false, now: now,
          to: Cursor.encode(scope: scope, epoch: fields.epoch, seq: to,
                            full_at: fields.full_at, full_due_at: fields.full_due_at, role: fields.role
          ),
          objects: changes.fetch(:objects), deleted: changes.fetch(:deleted),
          confirmed: confirmed_mutations(scope, client_id, fields.seq, to), changed_by: changes.fetch(:changed_by)
        )
      end

      # Every entry in the range counts, not just each object's latest: a
      # mutation whose change was overwritten in the same range is still
      # included in the state the client receives.
      def confirmed_mutations(scope, client_id, after, to)
        return [] unless UUID::REGEX.match?(client_id)

        ChangeLog.entries(scope: scope, after: after, to: to)
                 .where(client_id: client_id)
                 .order(:mutation_id)
                 .select_map(:mutation_id)
                 .uniq
      end

      # A reset includes everything, so it confirms every mutation in this
      # scope; the client knows that from `reset`, and which those are from
      # `confirmedUpTo`
      # The client's mutations apply in order, so a reset includes all of them
      # up to the last the server processed: a create the client never heard
      # back about, and that is missing from the reset, was deleted since
      # (SYNC-G-304)
      def processed_up_to(client_id:, user_id:)
        return 0 unless UUID::REGEX.match?(client_id)

        DB[:sync_clients].where(client_id: client_id, user_id: user_id).get(:last_mutation_id) || 0
      end

      def full(scope, cursor, state, membership, now)
        full_due_at = now + FULL_SYNC_INTERVAL - (rand * FULL_SYNC_JITTER)
        message(
          scope: scope, from: cursor, reset: true, now: now,
          to: Cursor.encode(scope: scope, epoch: state.fetch(:epoch), seq: state.fetch(:seq),
                            full_at: now, full_due_at: full_due_at, role: membership&.role
          ),
          objects: snapshot(scope, membership), deleted: [], confirmed: [], changed_by: {}
        )
      end

      def message(scope:, from:, to:, reset:, now:, objects:, deleted:, confirmed:, changed_by:)
        {
          type: "sync",
          scope: scope,
          from: from,
          to: to,
          reset: reset,
          # Server time of this read, for showing how fresh the data is
          syncedAt: now.iso8601(3),
          objects: objects,
          deleted: deleted,
          confirmedMutations: confirmed,
          changedBy: changed_by
        }
      end
    end
  end
end
