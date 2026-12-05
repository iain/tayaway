# frozen_string_literal: true

module Sync
  # Keeps the change log small (doc/sync/protocol-redesign.md, section 6).
  #
  # An entry superseded by a newer one for the same object is never needed:
  # any cursor below the old entry is also below the new one. Deletion
  # entries are the exception that can't simply stay, since nothing else
  # records the object; they go after DELETION_RETENTION, and the scope's
  # horizon moves past them so a cursor from before then resets instead of
  # missing the deletion.
  #
  # A compacted range is still delivered whole in one snapshot, so a client
  # always lands on a real server state, only skipping states in between.
  module CompactChangeLog
    # Shortening this is the one-way part; lengthening it is free.
    DELETION_RETENTION = 30 * 24 * 60 * 60

    class << self
      def call(now: Time.now)
        { superseded: delete_superseded, expired_deletions: delete_expired_deletions(now) }
      end

      private

      def delete_superseded
        DB[:sync_changes].with_sql_delete(<<~SQL)
          DELETE FROM sync_changes older
          USING sync_changes newer
          WHERE newer.scope = older.scope
            AND newer.object_type = older.object_type
            AND newer.object_id = older.object_id
            AND newer.seq > older.seq
        SQL
      end

      def delete_expired_deletions(now)
        cutoff = now - DELETION_RETENTION
        DB.transaction do
          removed = DB[:sync_changes]
                    .where(op: "delete")
                    .where { changed_at < cutoff }
                    .returning(:scope, :seq)
                    .delete
          horizons = removed.group_by { |row| row[:scope] }.transform_values { |rows| rows.map { |row| row[:seq] }.max }
          horizons.each do |scope, seq|
            DB[:sync_scopes].where(scope: scope).update(horizon: Sequel.function(:greatest, :horizon, seq))
          end
          removed.size
        end
      end
    end
  end
end
