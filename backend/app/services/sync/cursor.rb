# frozen_string_literal: true

require "base64"
require "json"

module Sync
  # The client's position in a scope's change log (doc/sync/protocol-
  # redesign.md, "The cursor"). Opaque to the client, which only stores it
  # and sends it back (SYNC-G-318), so its contents can change with
  # VERSION without a protocol change.
  #
  # full_due_at carries the periodic full sync's due time, so the server
  # decides it from its own clock alone (SYNC-G-313).
  module Cursor
    VERSION = 1

    Fields = Data.define(:scope, :epoch, :seq, :full_due_at)

    class << self
      def encode(scope:, epoch:, seq:, full_due_at:)
        Base64.urlsafe_encode64([VERSION, scope, epoch, seq, full_due_at.to_i].to_json, padding: false)
      end

      def decode(token)
        return nil unless token.is_a?(String)

        version, scope, epoch, seq, full_due_at = JSON.parse(Base64.urlsafe_decode64(token))
        if version == VERSION && scope.is_a?(String) && epoch.is_a?(String) && seq.is_a?(Integer) && full_due_at.is_a?(Integer)
          Fields.new(scope: scope, epoch: epoch, seq: seq, full_due_at: Time.at(full_due_at))
        end
      rescue ArgumentError, JSON::ParserError, TypeError, NoMethodError
        nil
      end
    end
  end
end
