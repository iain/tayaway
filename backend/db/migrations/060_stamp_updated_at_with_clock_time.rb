# frozen_string_literal: true

# NOW() is the transaction's start time. A mutation that waited on a row
# lock committed after a change stamped later than its own, and clients,
# which keep only newer copies, dropped it. clock_timestamp() is read after
# the trigger has the row lock, so stamps follow commit order per row.
Sequel.migration do
  up do
    run <<~SQL
      CREATE OR REPLACE FUNCTION update_updated_at_column()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.updated_at = clock_timestamp();
        RETURN NEW;
      END;
      $$ language 'plpgsql';
    SQL
  end

  down do
    run <<~SQL
      CREATE OR REPLACE FUNCTION update_updated_at_column()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
      END;
      $$ language 'plpgsql';
    SQL
  end
end
