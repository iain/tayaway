# frozen_string_literal: true

# Another protocol 2 leftover, replaced by sync_mutation. It has its own
# migration, and so its own transaction, because dropping idempotency_keys locks
# users. Holding that lock while waiting for this table can deadlock with a
# request that has written its audit row and then reads a user.
Sequel.migration do
  up do
    alter_table(:audit_log_entries) { drop_column :idempotency_key_hash }
  end

  down do
    alter_table(:audit_log_entries) { add_column :idempotency_key_hash, String, null: true, fixed: true, size: 64 }
  end
end
