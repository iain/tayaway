# frozen_string_literal: true

# The server can make the clients on one protocol version reset (SYNC-G-805):
# each client's version, as it last connected with, and the scopes each
# client still has to reset. A reset stays due until the client pulls from
# the cursor its reset gave, so a lost answer resets it again.
Sequel.migration do
  change do
    add_column :sync_clients, :protocol_version, Integer

    create_table(:sync_client_resets) do
      foreign_key :client_id, :sync_clients, type: :uuid, null: false, on_delete: :cascade
      String :scope, text: true, null: false
      # The full_due_at (epoch seconds) of the cursor the reset answer gave
      Bignum :served_due_at
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      primary_key %i[client_id scope]
    end
  end
end
