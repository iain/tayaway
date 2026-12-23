# frozen_string_literal: true

require "base64"
require "digest"
require "json"

module Sync
  # The client's position in a scope's change log (doc/sync/protocol-
  # redesign.md, "The cursor"). Opaque to the client, which only stores it
  # and sends it back (SYNC-G-318), so its contents can change with
  # VERSION without a protocol change.
  #
  # full_at is when the client last got everything, so a forced reset is due
  # for any cursor with an earlier one (SYNC-G-805). full_due_at carries the
  # periodic full sync's due time, so the server decides it from its own
  # clock alone (SYNC-G-313). policies is a digest of the permission policies
  # the client's objects were serialised under: permissions ride on each
  # object, so a deploy that changes a policy must reset clients, without
  # anyone remembering to (SYNC-G-702).
  module Cursor
    VERSION = 3
    POLICY_FILES = File.expand_path("../../policies/**/*.rb", __dir__)

    # evilution:equivalent: members are only ever passed by keyword
    Fields = Data.define(:scope, :epoch, :seq, :full_at, :full_due_at, :policies)

    class << self
      def encode(scope:, epoch:, seq:, full_at:, full_due_at:)
        # In microseconds: whole seconds could put a full sync before the
        # forced reset that caused it
        # evilution:equivalent: to_int truncates a Rational too
        full_at_usec = (full_at.to_r * 1_000_000).to_i
        # evilution:equivalent: Integer() converts a Time through to_i too
        payload = [VERSION, scope, epoch, seq, full_at_usec, full_due_at.to_i, POLICY_DIGEST]
        # evilution:equivalent: padding: nil leaves the padding off as well
        Base64.urlsafe_encode64(payload.to_json, padding: false)
      end

      # The start of the SHA-256 of the files' contents, in order
      def digest_of(paths)
        contents = paths.sum("") { |path| File.read(path) }
        Digest::SHA256.hexdigest(contents)[0, 16]
      end

      # nil for anything but a cursor of this version or the one before, which
      # had no full_at: it counts as before any forced reset.
      # TODO: remove version 2 a day or more after the release of version 3,
      # when every cursor of it is due for its full sync
      def decode(token)
        case JSON.parse(Base64.urlsafe_decode64(token.to_s))
        in [VERSION, String => scope, String => epoch, Integer => seq, Integer => full_at, Integer => full_due_at, policies]
          Fields.new(scope: scope, epoch: epoch, seq: seq, full_at: Time.at(0, full_at),
                     full_due_at: Time.at(full_due_at), policies: policies
          )
        in [2, String => scope, String => epoch, Integer => seq, Integer => full_due_at, policies]
          Fields.new(scope: scope, epoch: epoch, seq: seq, full_at: Time.at(0),
                     full_due_at: Time.at(full_due_at), policies: policies
          )
        else
          nil
        end
      # evilution:equivalent: nothing else in decode raises
      rescue ArgumentError, JSON::ParserError
        nil
      end
    end

    POLICY_DIGEST = digest_of(Dir[POLICY_FILES])
  end
end
