# frozen_string_literal: true

# Protocol 2 leftovers, dropped in the Sync Engine v2 maintenance window
# (doc/sync/launch-notes.md): destructive, so it runs only with the old app
# stopped. Mutation numbers replace idempotency keys, the change log replaces
# deleted_items, and audit rows name the queued command instead of its key.
Sequel.migration do
  up do
    drop_table(:idempotency_keys)
    drop_table(:deleted_items)
    alter_table(:audit_log_entries) do
      drop_column :idempotency_key_hash
      add_column :sync_mutation, String, null: true
    end
  end

  down do
    alter_table(:audit_log_entries) do
      drop_column :sync_mutation
      add_column :idempotency_key_hash, String, null: true, fixed: true, size: 64
    end
    create_table(:deleted_items) do
      column :id, :uuid, primary_key: true, default: Sequel.lit("gen_random_uuid()")
      column :workspace_id, :uuid, null: false
      String :object_type, null: false
      column :object_id, :uuid, null: false
      column :deleted_at, :timestamptz, null: false, default: Sequel::CURRENT_TIMESTAMP
      column :deleted_by, :uuid, null: true

      index %i[workspace_id deleted_at]
      index %i[object_type object_id]
    end
    create_table(:idempotency_keys) do
      String :idempotency_key_hash, null: false, fixed: true, size: 64
      foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade
      String :request_fingerprint, null: false
      Integer :response_status, null: false
      String :response_body, null: false, text: true
      column :created_at, :timestamptz, null: false

      primary_key %i[user_id idempotency_key_hash]

      index :created_at
    end
  end
end
