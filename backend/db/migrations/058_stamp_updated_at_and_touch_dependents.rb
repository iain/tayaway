# frozen_string_literal: true

# Sync Engine v2: what a client reads from a row is stamped and kept current
# by the database, in commit order, so the strictly-newer-wins merge on the
# client holds.
#
# Stamping (SYNC-G-301). NOW() is the transaction's start time. A mutation
# that waited on a row lock committed after a change stamped later than its
# own, and clients, which keep only newer copies, dropped it. clock_timestamp()
# is read after the trigger has the row lock, so stamps follow commit order
# per row.
#
# Derived objects (SYNC-G-315). Some objects are serialised with fields
# derived from other rows, such as an event's attendanceIds or whether it may
# be deleted while it has expenses; a member is serialised from its membership
# and its user's row. A change to such a row changes the derived object too,
# but only the row itself was logged, so clients that caught up kept the old
# derived fields until their next reset.
#
# Each dependency below touches the derived object's updated_at when a row it
# reads appears, disappears or changes a column it reads. The derived
# object's own sync trigger then logs it, and clients, which keep only a
# strictly newer updatedAt, take the new version. The users row's updated_at
# moves on every update (update_users_updated_at), so reading it touches the
# memberships on any change.
Sequel.migration do
  # [table, derived table, "derived column:column, …", other columns read]
  dependencies = [
    ["workspace_memberships", "workspaces", "id:workspace_id"], # memberIds
    ["date_polls", "events", "id:event_id"], # datePollId
    ["attendances", "events", "id:event_id"], # attendanceIds
    ["attendances", "guests", "id:guest_id"], # has_attendances
    ["attendances", "attendances", "event_id:event_id,user_id:host_user_id", "status,guest_id"], # host's has_going_guests
    ["expenses", "events", "id:event_id"], # has_expenses
    ["expenses", "attendances", "event_id:event_id,user_id:user_id"], # has_expenses
    ["settlements", "events", "id:event_id"], # has_expenses
    ["settlements", "settlements", "id:previous_settlement_id"], # has_successor
    ["settlements", "settlement_transfers", "settlement_id:previous_settlement_id"], # has_successor
    ["expense_participants", "expenses", "id:expense_id"], # participantIds
    ["date_ranges", "date_polls", "id:date_poll_id"], # dateRangeIds
    ["chores", "chore_rosters", "id:chore_roster_id"], # choreIds
    ["chore_assignments", "chores", "id:chore_id"], # assignmentIds
    ["settlement_transfers", "settlements", "id:settlement_id"], # transferIds
    ["users", "workspace_memberships", "user_id:id", "updated_at"] # member fields from the user's row
  ]

  trigger_name = ->(table, derived) { "#{table}_touch_#{derived}" }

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

    run <<~SQL
      -- Touches the rows of `derived` whose columns equal the row's, as
      -- `match` pairs them; nothing when one of the row's values is null.
      CREATE FUNCTION sync_touch_derived(derived text, match text[], row_data jsonb) RETURNS void AS $$
      DECLARE
        pair text;
        conditions text[] := '{}';
      BEGIN
        FOREACH pair IN ARRAY match LOOP
          IF row_data ->> split_part(pair, ':', 2) IS NULL THEN
            RETURN;
          END IF;
          conditions := conditions || format('%I = %L', split_part(pair, ':', 1), row_data ->> split_part(pair, ':', 2));
        END LOOP;
        EXECUTE format('UPDATE %I SET updated_at = clock_timestamp() WHERE %s', derived, array_to_string(conditions, ' AND '));
      END;
      $$ LANGUAGE plpgsql;

      -- TG_ARGV: derived table, "derived column:column, …", other columns
      -- read (see the migration).
      CREATE FUNCTION sync_touch_derived_change() RETURNS trigger AS $$
      DECLARE
        derived text := TG_ARGV[0];
        match text[] := string_to_array(TG_ARGV[1], ',');
        read_columns text[] := string_to_array(TG_ARGV[2], ',');
        pair text;
        column_name text;
        moved boolean := false;
        changed boolean := false;
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          FOREACH pair IN ARRAY match LOOP
            column_name := split_part(pair, ':', 2);
            IF to_jsonb(OLD) -> column_name IS DISTINCT FROM to_jsonb(NEW) -> column_name THEN
              moved := true;
            END IF;
          END LOOP;
          FOREACH column_name IN ARRAY read_columns LOOP
            IF to_jsonb(OLD) -> column_name IS DISTINCT FROM to_jsonb(NEW) -> column_name THEN
              changed := true;
            END IF;
          END LOOP;
        END IF;

        IF TG_OP = 'INSERT' OR moved OR changed THEN
          PERFORM sync_touch_derived(derived, match, to_jsonb(NEW));
        END IF;
        IF TG_OP = 'DELETE' OR moved THEN
          PERFORM sync_touch_derived(derived, match, to_jsonb(OLD));
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    SQL

    dependencies.each do |table, derived, match, read_columns|
      run <<~SQL
        CREATE TRIGGER #{trigger_name.call(table, derived)}
        AFTER INSERT OR UPDATE OR DELETE ON #{table}
        FOR EACH ROW EXECUTE FUNCTION sync_touch_derived_change('#{derived}', '#{match}', '#{read_columns}')
      SQL
    end
  end

  down do
    dependencies.each do |table, derived, _match, _read_columns|
      run "DROP TRIGGER #{trigger_name.call(table, derived)} ON #{table}"
    end
    run <<~SQL
      DROP FUNCTION sync_touch_derived_change();
      DROP FUNCTION sync_touch_derived(text, text[], jsonb);
    SQL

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
