# frozen_string_literal: true

# Announces a row to clients that need a fresh copy even when its data
# didn't change: some services re-announce a row so clients recompute
# permissions derived from other rows (a predecessor settlement after a
# delete). Clients only hear about rows in the change log, and a touch of
# updated_at fires the row's deferred change-log trigger at commit, with the
# request's mutation tag, and makes clients accept the new copy. Rows that
# did change are logged by the trigger anyway; announcing them too is
# harmless. Deletions are always logged by the trigger.
#
# @example
#   Broadcaster.object_changed("settlement", predecessor_id)
module Broadcaster
  class << self
    def object_changed(object_type, object_id)
      entry = ObjectRegistry::BY_KEY[object_type.to_s]
      return unless entry

      # updated_at, not the key: an update that sets the key takes a lock
      # that conflicts with concurrent inserts of child rows
      table = Object.const_get(entry.model).table_name
      DB[table].where(id: object_id.to_s).update(updated_at: Sequel::CURRENT_TIMESTAMP)
    end
  end
end
