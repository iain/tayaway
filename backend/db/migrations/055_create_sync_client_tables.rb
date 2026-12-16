# frozen_string_literal: true

# Sync Engine v2: the tables the server keeps for clients. New tables and one
# nullable column only, so nothing the running release does is affected.
#
# - sync_clients: each client numbers its mutations, and the server keeps the
#   last number it processed per client, so every resend is recognised however
#   late it comes (doc/sync/protocol-redesign.md, section 3). It also keeps the
#   protocol version the client last connected with.
# - sync_mutation_outcomes: kept until the client acknowledges them. A
#   rejection names who changed what it touched first (SYNC-G-604), and a
#   resend after a lost answer gets the stored outcome, so the name is stored
#   with it.
# - sync_client_resets: the server can make the clients on one protocol
#   version reset (SYNC-G-805). A reset stays due until the client pulls from
#   the cursor its reset gave, so a lost answer resets it again.
# - sync_client_reports: what clients report about sync health (SYNC-G-1102):
#   rejections, changes they couldn't apply, divergence, stuck commands, lost
#   storage, replay timings. Codes and counts only, never user content
#   (SYNC-G-1107). Pruned after 30 days.
# - sync_field_authors: overwrite detection (SYNC-G-504) tells the author of
#   a replaced value what it was. The change log says only who changed an
#   object last, so this records who last set each field, with a digest of the
#   value they set: a notice goes out only when that is the value replaced.
# - audit_log_entries.sync_mutation: names the queued command that made an
#   audit row (`client:mutation`, from the request context). The column it
#   replaces, idempotency_key_hash, stays until a later release.
Sequel.migration do
  up do
    create_table(:sync_clients) do
      uuid :client_id, primary_key: true
      foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade, index: true
      Bignum :last_mutation_id, null: false, default: 0
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      DateTime :updated_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      Integer :protocol_version
    end

    create_table(:sync_mutation_outcomes) do
      foreign_key :client_id, :sync_clients, type: :uuid, null: false, on_delete: :cascade
      Bignum :mutation_id, null: false
      Integer :response_status, null: false
      String :response_body, text: true, null: false
      # The scopes the mutation changed, comma-separated: its confirmation
      # is a sync message for each of them that includes it
      String :scopes, text: true, null: false, default: ""
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      String :conflict_by, text: true
      primary_key %i[client_id mutation_id]
    end

    create_table(:sync_client_resets) do
      foreign_key :client_id, :sync_clients, type: :uuid, null: false, on_delete: :cascade
      String :scope, text: true, null: false
      # The full_due_at (epoch seconds) of the cursor the reset answer gave
      Bignum :served_due_at
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      primary_key %i[client_id scope]
    end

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

    create_table(:sync_field_authors) do
      String :object_type, null: false
      uuid :object_id, null: false
      String :field, null: false
      foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade, index: true
      String :value_digest, null: false
      DateTime :set_at, null: false, default: Sequel::CURRENT_TIMESTAMP, index: true
      primary_key %i[object_type object_id field]
    end

    alter_table(:audit_log_entries) do
      add_column :sync_mutation, String, null: true
    end
  end

  down do
    alter_table(:audit_log_entries) do
      drop_column :sync_mutation
    end
    drop_table(:sync_field_authors)
    drop_table(:sync_client_reports)
    drop_table(:sync_client_resets)
    drop_table(:sync_mutation_outcomes)
    drop_table(:sync_clients)
  end
end
