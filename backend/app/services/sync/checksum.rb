# frozen_string_literal: true

require "digest"

module Sync
  # A fingerprint of a scope's state, for divergence detection (SYNC-G-313):
  # SHA-256 over each object's "type:id:updatedAt", sorted, one per line. The
  # client computes the same over its own server state for the scope.
  module Checksum
    class << self
      def of(objects)
        lines = objects.map { |o| "#{o[:objectType]}:#{o[:id]}:#{o[:updatedAt]}" }
        Digest::SHA256.hexdigest(lines.sort.join("\n"))
      end
    end
  end
end
