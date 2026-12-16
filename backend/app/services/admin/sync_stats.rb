# frozen_string_literal: true

module Admin
  # Sync Engine v2 health for the admin dashboard (SYNC-G-1103): clients,
  # what they reported in the last day, and the clients reporting most,
  # which are the stuck or diverged ones worth a look. Its own file so
  # mutation testing of sync code covers it (doc/sync/test-framework.md).
  module SyncStats
    WINDOW = 86_400
    TROUBLED_LIMIT = 20

    class << self
      def call
        db = AdminDb.connection
        reports = db[:sync_client_reports].where(Sequel[:created_at] > Time.now - WINDOW)
        {
          clients: db[:sync_clients].count,
          reports_24h: reports.group_and_count(:kind).as_hash(:kind, :count),
          troubled: troubled(reports)
        }
      end

      # evilution:equivalent: visibility doesn't change what call returns
      private

      def troubled(reports)
        from_clients = reports.exclude(client_id: nil)
        # evilution:equivalent: the grouping columns' order changes nothing
        per_client = from_clients.select_group(:client_id, :user_id)
        per_client.select_append { count.function.*.as(:reports) }.reverse(:reports).limit(TROUBLED_LIMIT).all
      end
    end
  end
end
