# frozen_string_literal: true

# Overwrite detection (SYNC-G-504) tells the author of a replaced value what
# it was. The change log says only who changed an object last, so this
# records who last set each field, with a digest of the value they set: a
# notice goes out only when that is the value replaced.
Sequel.migration do
  up do
    create_table(:sync_field_authors) do
      String :object_type, null: false
      uuid :object_id, null: false
      String :field, null: false
      foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade, index: true
      String :value_digest, null: false
      DateTime :set_at, null: false, default: Sequel::CURRENT_TIMESTAMP, index: true
      primary_key %i[object_type object_id field]
    end
  end

  down do
    drop_table(:sync_field_authors)
  end
end
