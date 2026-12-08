# frozen_string_literal: true

module Sync
  # Everything in a workspace that a member may see: the snapshot behind a
  # reset (Sync::Pull) and behind a checksum. Changes since a cursor come
  # from the change log (Sync::ChangeLog), not from here.
  #
  # @example
  #   Sync::WorkspaceSync.call(membership: membership)
  module WorkspaceSync
    # evilution:equivalent: nothing in the database was changed in the first seconds of 1970
    EVERYTHING = Time.at(0)

    class << self
      def call(membership:)
        pool = PoolSerializer.new(membership: membership)
        # evilution:equivalent: filter is select
        types = ObjectRegistry::TYPES.select(&:workspace_audience?)
        # evilution:equivalent: the pool keys objects by type and id, so the order types are added in doesn't matter
        types.each do |entry|
          pool.add(entry.key, Object.const_get(entry.model).changed_since(membership.workspace_id, EVERYTHING))
        end
        pool.to_a
      end
    end
  end
end
