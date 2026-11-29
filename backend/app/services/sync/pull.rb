# frozen_string_literal: true

module Sync
  # Brings a client's copy of one scope up to date from its cursor (doc/sync/
  # protocol-redesign.md, section 2). The answer to a `pull` message, to a
  # poke, and to a reconnect alike: live updates and catch-up are the same
  # query (SYNC-G-304).
  #
  # A cursor that can't be brought up to date (none, another scope, another
  # epoch, behind the compaction horizon, ahead of the counter, or due for
  # its periodic full sync) gets everything instead, marked `reset`
  # (SYNC-G-309).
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
      def call(scope:, cursor:, user_id:, client_id: nil, verify: false, now: Time.now)
        Success()
          .bind { authorize(scope, user_id.to_s) }
          .bind { |membership| Success(read(scope, cursor, membership, client_id, now, verify)) }
      end

      private

      # Returns the viewer's membership for a workspace scope, nil for the
      # user's own scope.
      def authorize(scope, user_id)
        kind, id = scope.to_s.split(":", 2)
        membership = WorkspaceMembership.find_by_workspace_and_user(id, user_id) if kind == "workspace" && UUID::REGEX.match?(id.to_s)
        if kind == "user" && id == user_id
          Success(nil)
        elsif membership
          Success(membership)
        else
          Failure(ServiceError.forbidden("Not allowed to sync #{scope}"))
        end
      end

      def read(scope, cursor, membership, client_id, now, verify)
        DB[:sync_scopes].insert_conflict.insert(scope: scope)
        DB.transaction(isolation: :repeatable) do
          state = DB[:sync_scopes].where(scope: scope).first
          fields = Cursor.decode(cursor)
          message = if resumable?(fields, scope, state, now)
                      partial(scope, cursor, fields, membership, client_id, now)
                    else
                      full(scope, cursor, state, membership, now)
                    end
          message[:checksum] = Checksum.of(snapshot(scope, membership)[:objects]) if verify
          message
        end
      end

      def snapshot(scope, membership)
        if membership
          WorkspaceSync.call(workspace_id: membership.workspace_id, membership: membership)
        else
          PersonalSync.call(user_id: scope.delete_prefix("user:"))
        end
      end

      def resumable?(fields, scope, state, now)
        !fields.nil? &&
          fields.scope == scope &&
          fields.epoch == state[:epoch].to_s &&
          fields.seq.between?(state[:horizon], state[:seq]) &&
          fields.policies == Cursor.policy_digest &&
          now < fields.full_due_at
      end

      def partial(scope, cursor, fields, membership, client_id, now)
        changes = ChangeLog.catch_up(scope: scope, after: fields.seq, membership: membership)
        to = Cursor.encode(scope: scope, epoch: fields.epoch, seq: changes[:to], full_due_at: fields.full_due_at)
        confirmed = confirmed_mutations(scope, client_id, fields.seq, changes[:to])
        message(scope, cursor, to, false, now, changes.merge(confirmed: confirmed))
      end

      # Every entry in the range counts, not just each object's latest: a
      # mutation whose change was overwritten in the same range is still
      # included in the state the client receives.
      def confirmed_mutations(scope, client_id, after, to)
        return [] unless client_id && UUID::REGEX.match?(client_id.to_s)

        DB[:sync_changes]
          .where(scope: scope, client_id: client_id.to_s)
          .where { (seq > after) & (seq <= to) }
          .distinct.order(:mutation_id).select_map(:mutation_id)
      end

      def full(scope, cursor, state, membership, now)
        full_due_at = now + FULL_SYNC_INTERVAL - (rand * FULL_SYNC_JITTER)
        to = Cursor.encode(scope: scope, epoch: state[:epoch].to_s, seq: state[:seq], full_due_at: full_due_at)
        objects = snapshot(scope, membership)[:objects]
        # A reset includes everything, so it confirms every mutation in this
        # scope; the client knows that from `reset`
        message(scope, cursor, to, true, now, { objects: objects, deleted: [], confirmed: [] })
      end

      def message(scope, from, to, reset, now, changes)
        {
          type: "sync",
          scope: scope,
          from: from,
          to: to,
          reset: reset,
          # Server time of this read, for showing how fresh the data is
          syncedAt: now.iso8601(3),
          objects: changes[:objects],
          deleted: changes[:deleted],
          confirmedMutations: changes[:confirmed],
          changedBy: changes[:changed_by] || {}
        }
      end
    end
  end
end
