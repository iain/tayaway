# frozen_string_literal: true

module Sync
  # Stores what a client reports about sync health (SYNC-G-1102). Only
  # known kinds, and only allow-listed detail keys holding numbers or short
  # codes, so no user content can be stored (SYNC-G-1107).
  module RecordReports
    KINDS = %w[rejection apply_failure divergence stuck storage_lost replay].freeze
    DETAIL_KEYS = %w[status objectType method attempts count ms scopeKind].freeze
    CODE = /\A[A-Za-z0-9_.:-]{1,40}\z/
    MAX_PER_BATCH = 50

    class << self
      def call(user_id:, client_id:, protocol_version:, reports:)
        rows = Array(reports).first(MAX_PER_BATCH).filter_map do |report|
          next unless report.is_a?(Hash) && KINDS.include?(report["kind"])

          { user_id: user_id, client_id: uuid_or_nil(client_id), kind: report["kind"],
            details: Sequel.pg_jsonb(clean(report["details"])), protocol_version: protocol_version }
        end
        DB[:sync_client_reports].multi_insert(rows) if rows.any?
        Success(rows.size)
      end

      private

      def clean(details)
        return {} unless details.is_a?(Hash)

        details.slice(*DETAIL_KEYS).select do |_key, value|
          value.is_a?(Integer) || (value.is_a?(String) && CODE.match?(value))
        end
      end

      def uuid_or_nil(value)
        UUID::REGEX.match?(value.to_s) ? value.to_s : nil
      end
    end
  end
end
