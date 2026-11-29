# frozen_string_literal: true

# Findable tells "gone" from "not found" by looking up an object's deletion in
# the change log, without knowing its scope; sync_changes_object leads with
# scope and can't serve that.
Sequel.migration do
  no_transaction

  up do
    run <<~SQL
      CREATE INDEX CONCURRENTLY IF NOT EXISTS sync_changes_deletions
        ON sync_changes (object_id, object_type) WHERE op = 'delete';
    SQL
  end

  down do
    run "DROP INDEX CONCURRENTLY IF EXISTS sync_changes_deletions;"
  end
end
