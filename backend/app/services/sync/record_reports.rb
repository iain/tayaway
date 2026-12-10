# frozen_string_literal: true

module Sync
  # Stores what a client reports about sync health (SYNC-G-1102). Only
  # known kinds, and only allow-listed detail keys holding numbers or short
  # codes, so no user content can be stored (SYNC-G-1107).
  module RecordReports
    # evilution:equivalent: nothing mutates it
    KINDS = %w[rejection apply_failure divergence stuck storage_lost replay queue unhandled].freeze
    # evilution:equivalent: nothing mutates it
    DETAIL_KEYS = %w[status objectType method attempts count ms scopeKind messageType].freeze
    CODE = /\A[A-Za-z0-9_.:-]{1,40}\z/
    MAX_PER_BATCH = 50

    class << self
      def call(user_id:, client_id:, protocol_version:, reports:)
        client = uuid_or_nil(client_id)
        rows = Array(reports).first(MAX_PER_BATCH).filter_map do |report|
          if known?(report)
            { user_id: user_id, client_id: client, kind: report.fetch("kind"),
              details: Sequel.pg_jsonb(clean(report["details"])), protocol_version: protocol_version }
          end
        end
        DB[:sync_client_reports].multi_insert(rows)
        # evilution:equivalent: length is size for an array
        Success(rows.size)
      end

      # evilution:equivalent: visibility only
      private

      def known?(report)
        case report
        in Hash then KINDS.include?(report["kind"])
        # evilution:equivalent: nil is as false to the caller
        else false
        end
      end

      def clean(details)
        case details
        in Hash
          listed = details.slice(*DETAIL_KEYS)
          # evilution:equivalent: filter is select
          listed.select do |_key, value|
            allowed?(value)
          end
        else
          {}
        end
      end

      def allowed?(value)
        case value
        in Integer then true
        in String then CODE.match?(value)
        # evilution:equivalent: nil is as false to the caller
        else false
        end
      end

      def uuid_or_nil(value)
        value if UUID::REGEX.match?(value.to_s)
      end
    end
  end
end
