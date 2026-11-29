# frozen_string_literal: true

# Sync Engine v2, operations (SYNC-G-1102): what clients report about sync
# health: rejections, changes they couldn't apply, divergence, stuck
# commands, lost storage, replay timings. Codes and counts only, never user
# content (SYNC-G-1107). Pruned after 30 days.
Sequel.migration do
  change do
    create_table(:sync_client_reports) do
      primary_key :id, type: :Bignum
      foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade
      uuid :client_id
      String :kind, null: false
      jsonb :details, null: false, default: Sequel.lit("'{}'::jsonb")
      Integer :protocol_version
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      index :created_at
      index :user_id
    end
  end
end
