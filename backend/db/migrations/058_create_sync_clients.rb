# frozen_string_literal: true

# Sync Engine v2, phase C (doc/sync/protocol-redesign.md, section 3): each
# client numbers its mutations, and the server keeps the last number it
# processed per client, so every resend is recognised however late it
# comes. Outcomes stay until the client acknowledges them.
Sequel.migration do
  up do
    create_table(:sync_clients) do
      uuid :client_id, primary_key: true
      foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade, index: true
      Bignum :last_mutation_id, null: false, default: 0
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      DateTime :updated_at, null: false, default: Sequel::CURRENT_TIMESTAMP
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
      primary_key %i[client_id mutation_id]
    end
  end

  down do
    drop_table(:sync_mutation_outcomes)
    drop_table(:sync_clients)
  end
end
