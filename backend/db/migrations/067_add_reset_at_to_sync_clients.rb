# frozen_string_literal: true

# When Sync::ForceReset.protocol last made the client reset (SYNC-G-805). It
# replaces sync_client_resets, which a later release drops. Its rows needn't
# be copied: the release with this column no longer accepts the cursors from
# before it, so every client resets anyway.
Sequel.migration do
  up do
    alter_table(:sync_clients) do
      add_column :reset_at, :timestamptz, null: true
    end
  end

  down do
    alter_table(:sync_clients) do
      drop_column :reset_at
    end
  end
end
