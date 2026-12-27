# frozen_string_literal: true

# The VAPID key a subscription was made for, as it can only be reached with
# that key. It stays empty for the rows from before this column.
Sequel.migration do
  up do
    alter_table(:push_subscriptions) do
      add_column :vapid_public_key, :text, null: true
    end
  end

  down do
    alter_table(:push_subscriptions) do
      drop_column :vapid_public_key
    end
  end
end
