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
    class << self
      # The latest entry per object numbered above `after`, up to `to`.
      def changes_since(scope:, after:, to: nil)
        dataset = DB[:sync_changes].where(scope: scope).where { seq > after }
        dataset = dataset.where { seq <= to } if to
        dataset
          .distinct(:object_type, :object_id)
          .order(:object_type, :object_id, Sequel.desc(:seq))
          .select(:object_type, :object_id, :op, :seq, :client_id, :mutation_id)
          .all
      end

      def head(scope:)
        DB[:sync_scopes].where(scope: scope).get(:seq) || 0
      end

      # Everything a client at `after` needs to reach the head: the current
      # rows of changed objects, serialised for the viewer, the deleted
      # objects, the mutations the changes carry, and the new cursor.
      def catch_up(scope:, after:, membership: nil)
        to = head(scope: scope)
        changes = changes_since(scope: scope, after: after, to: to)
        pool = membership ? PoolSerializer.new(membership: membership) : PoolSerializer.new
        deleted = changes.select { |c| c[:op] == "delete" }.map { |c| deletion(c[:object_type], c[:object_id]) }

        changes.reject { |c| c[:op] == "delete" }.group_by { |c| c[:object_type] }.each do |object_type, upserts|
          entry = ObjectRegistry::BY_KEY.fetch(object_type)
          ids = upserts.map { |c| c[:object_id] }
          model = Object.const_get(entry.model)
          # In one snapshot a deleted row's deletion entry is visible with
          # it, so rows are only missing outside REPEATABLE READ, for a
          # deletion numbered after `to` that the next catch-up sends.
          rows, left_out = model.find_many(ids).partition { |row| synced?(model, row) }
          pool.add(object_type, rows) if rows.any?
          deleted.concat(left_out.map { |row| deletion(object_type, row.id) })
        end

        { from: after, to: to, objects: pool.to_a, deleted: deleted, mutations: mutations_of(changes),
          changed_by: changed_by(changes) }
      end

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
        { objectType: ObjectRegistry::BY_KEY.fetch(object_type).client_type, id: object_id.to_s }
      end

      # Object id => the user whose client made its latest change, for
      # changes a client made (SYNC-G-1004). Jobs and admin edits carry no
      # client and stay unattributed.
      def changed_by(changes)
        client_ids = changes.filter_map { |c| c[:client_id] }.uniq
        return {} if client_ids.empty?

        users = DB[:sync_clients].where(client_id: client_ids).select_hash(:client_id, :user_id)
        changes.each_with_object({}) do |change, attribution|
          user_id = users[change[:client_id]]
          attribution[change[:object_id].to_s] = user_id.to_s if user_id
        end
      end

      def mutations_of(changes)
        changes
          .select { |c| c[:client_id] }
          .map { |c| { clientId: c[:client_id].to_s, mutationId: c[:mutation_id] } }
          .uniq
      end
    end
  end
end
