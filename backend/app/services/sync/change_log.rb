# frozen_string_literal: true

module Sync
  # Reads the per-scope change log that the sync_log_change triggers write
  # (doc/sync/protocol-redesign.md, sections 1 and 2). A scope is
  # "workspace:<id>" or "user:<id>"; its entries are numbered at commit, so
  # everything numbered at or below a cursor is already visible to a reader.
  #
  # Callers that need rows, log and head to agree run these inside one
  # REPEATABLE READ transaction.
  module ChangeLog
    # DISTINCT ON and the start of its ORDER BY: one entry per object
    # evilution:equivalent: object ids are UUIDs, so the type only spells out what an object is; nothing mutates it
    OBJECT = %i[object_type object_id].freeze
    # What a change says, with the user whose client made it, if one did.
    # Only client_id is in both tables.
    # evilution:equivalent: nothing mutates it
    COLUMNS = [:object_type, :object_id, :op, Sequel[:sync_changes][:client_id], :mutation_id, :user_id].freeze

    class << self
      # The latest entry per object numbered above `after`, up to `to`.
      def changes_since(scope:, after:, to:)
        DB[:sync_changes]
          .where(scope: scope)
          .where { (seq > after) & (seq <= to) }
          .left_join(:sync_clients, client_id: Sequel[:sync_changes][:client_id])
          .distinct(*OBJECT)
          .order(*OBJECT, Sequel.desc(:seq))
          .select(*COLUMNS)
          .all
      end

      def head(scope:)
        DB[:sync_scopes].where(scope: scope).get(:seq) || 0
      end

      # Everything a client at `after` needs to reach the head: the current
      # rows of changed objects, serialised for the viewer, the deleted
      # objects, the mutations the changes carry, and the new cursor.
      def catch_up(scope:, after:, membership:)
        to = head(scope: scope)
        changes = changes_since(scope: scope, after: after, to: to)
        removed, changed = changes.partition { |c| c.fetch(:op) == "delete" }
        pool = PoolSerializer.new(membership: membership)
        # evilution:equivalent: map! and flat_map give the same on partition's fresh array of hashes
        deleted = removed.map do |c|
          deletion(c.fetch(:object_type), c.fetch(:object_id))
        end

        by_type = changed.group_by { |c| c.fetch(:object_type) }
        # evilution:equivalent: the order types are added in, and each's return value, are immaterial
        by_type.each do |object_type, upserts|
          model = Object.const_get(ObjectRegistry::BY_KEY.fetch(object_type).model)
          # evilution:equivalent: map! and flat_map give the same on group_by's fresh array of ids
          ids = upserts.map do |c|
            c.fetch(:object_id)
          end
          # In one snapshot a deleted row's deletion entry is visible with
          # it, so rows are only missing outside REPEATABLE READ, for a
          # deletion numbered after `to` that the next catch-up sends.
          rows, left_out = model.find_many(ids).partition { |row| synced?(model, row) }
          pool.add(object_type, rows)
          # evilution:equivalent: map! and flat_map give the same on partition's fresh array of hashes
          left_out_deletions = left_out.map do |row|
            deletion(object_type, row.id)
          end
          deleted.concat(left_out_deletions)
        end

        { from: after, to: to, objects: pool.to_a, deleted: deleted, mutations: mutations_of(changes),
          changed_by: changed_by(changes) }
      end

      # evilution:equivalent: nothing outside calls these
      private

      # A model whose scope snapshot leaves some rows out (Sync::Checksum
      # reads that snapshot) says which with `synced?`; the log sends the
      # rest as deletions, so both agree
      def synced?(model, row)
        if model.respond_to?(:synced?)
          model.synced?(row)
        else
          true
        end
      end

      def deletion(object_type, object_id)
        { objectType: ObjectRegistry::BY_KEY.fetch(object_type).client_type, id: object_id }
      end

      # Object id => the user whose client made its latest change, for
      # changes a client made (SYNC-G-1004). Jobs and admin edits carry no
      # client and stay unattributed.
      def changed_by(changes)
        changes.each_with_object({}) do |change, attribution|
          user_id = change.fetch(:user_id)
          attribution[change.fetch(:object_id)] = user_id if user_id
        end
      end

      def mutations_of(changes)
        # evilution:equivalent: filter is select
        made = changes.select do |c|
          c.fetch(:client_id)
        end
        # evilution:equivalent: map! and flat_map give the same on select's fresh array of hashes
        mutations = made.map do |c|
          { clientId: c.fetch(:client_id), mutationId: c.fetch(:mutation_id) }
        end
        mutations.uniq
      end
    end
  end
end
