# frozen_string_literal: true

module Sync
  # Remembers the protocol version each sync client last connected with, so
  # the server can make the clients on one version reset (SYNC-G-805)
  module ClientVersion
    class << self
      # A client id that belongs to another user is left alone
      def record(client_id:, user_id:, protocol_version:)
        return unless UUID::REGEX.match?(client_id)

        DB[:sync_clients]
          .insert_conflict(target: :client_id, update: { protocol_version: protocol_version },
                           update_where: { Sequel[:sync_clients][:user_id] => user_id }
          )
          .insert(client_id: client_id, user_id: user_id, protocol_version: protocol_version)
      end
    end
  end
end
