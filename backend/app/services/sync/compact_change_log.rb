# frozen_string_literal: true

module Sync
  # Keeps the change log small (doc/sync/protocol-redesign.md, section 6).
  #
  # An entry superseded by a newer one for the same object is never needed
  # for the objects: any cursor below the old entry is also below the new
  # one. Two kinds of entry are needed for longer, and go after RETENTION,
  # when the scope's horizon moves past them so a cursor from before then
  # resets instead of missing them:
  #
  # - deletion entries, since nothing else records the object;
  # - superseded entries that carry a client's mutation, since a pull
  #   confirms a mutation from the entries in its range (SYNC-G-403), and a
  #   reset confirms them all. One whose newer entry carries the same
  #   mutation is not needed.
  #
  # A compacted range is still delivered whole in one snapshot, so a client
  # always lands on a real server state, only skipping states in between.
  module CompactChangeLog
    # Shortening this is the one-way part; lengthening it is free.
    RETENTION = 30 * 24 * 60 * 60

    class << self
      # Expired confirmations go before expired deletions: one superseded
      # only by a deletion would otherwise outlive it, superseded by nothing
      def call(now: Time.now)
        cutoff = now - RETENTION
        {
          superseded: delete_superseded,
          expired_confirmations: delete_expired_confirmations(cutoff),
          expired_deletions: delete_expired_deletions(cutoff)
        }
      end

      private

      def delete_superseded
        DB.dataset.with_sql_delete(<<~SQL)
          DELETE FROM sync_changes older
          USING sync_changes newer
          WHERE newer.scope = older.scope
            AND newer.object_type = older.object_type
            AND newer.object_id = older.object_id
            AND newer.seq > older.seq
            AND (
              older.mutation_id IS NULL
              OR (newer.client_id = older.client_id AND newer.mutation_id = older.mutation_id)
            )
        SQL
      end

      def delete_expired_confirmations(cutoff)
        delete_moving_horizons(<<~SQL, cutoff)
          DELETE FROM sync_changes older
          USING sync_changes newer
          WHERE newer.scope = older.scope
            AND newer.object_type = older.object_type
            AND newer.object_id = older.object_id
            AND newer.seq > older.seq
            AND older.mutation_id IS NOT NULL
            AND older.changed_at < ?
          RETURNING older.scope, older.seq
        SQL
      end

      def delete_expired_deletions(cutoff)
        delete_moving_horizons(<<~SQL, cutoff)
          DELETE FROM sync_changes
          WHERE op = 'delete' AND changed_at < ?
          RETURNING scope, seq
        SQL
      end

      # One statement, so each scope's horizon moves exactly when its
      # entries go, and never back
      def delete_moving_horizons(delete, cutoff)
        DB.fetch(<<~SQL, cutoff).single_value
          WITH removed AS (#{delete}),
          latest AS (SELECT scope, MAX(seq) AS seq FROM removed GROUP BY scope),
          moved AS (
            UPDATE sync_scopes SET horizon = GREATEST(sync_scopes.horizon, latest.seq)
            FROM latest
            WHERE sync_scopes.scope = latest.scope
          )
          SELECT COUNT(*)::integer AS removed FROM removed
        SQL
      end
    end
  end
end
