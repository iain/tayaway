# frozen_string_literal: true

# A rejection names who changed what it touched first (SYNC-G-604). A resend
# after a lost answer gets the stored outcome, so the name is stored with it.
Sequel.migration do
  change do
    add_column :sync_mutation_outcomes, :conflict_by, String, text: true
  end
end
