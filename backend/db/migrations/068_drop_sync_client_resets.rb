# frozen_string_literal: true

# Replaced by sync_clients.reset_at (migration 067), and unused by the release
# with that migration. Releases from before it can't run against the database
# after this. `down` brings back the structure, not the rows.
Sequel.migration do
  up do
    # Dropping locks this one too, because of the foreign key. Signing out
    # locks it first, so taking them the other way round can deadlock.
    run "LOCK TABLE sync_clients IN ACCESS EXCLUSIVE MODE"
    drop_table(:sync_client_resets)
  end

  down do
    create_table(:sync_client_resets) do
      foreign_key :client_id, :sync_clients, type: :uuid, null: false, on_delete: :cascade
      String :scope, text: true, null: false
      Bignum :served_due_at
      DateTime :created_at, null: false, default: Sequel::CURRENT_TIMESTAMP
      primary_key %i[client_id scope]
    end
  end
end
