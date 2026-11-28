# frozen_string_literal: true

# Sync Engine v2, phase A (doc/sync/protocol-redesign.md): the change-log
# trigger names a change's scope from the row itself, so every synced table
# needs its workspace. These twelve reached it only through a parent, which
# a cascaded delete may already have removed by the time the trigger runs.
#
# Additive: the column is nullable for now. A BEFORE INSERT trigger fills it
# from the parent, so no service has to change and rows inserted by code
# still running the previous release get it too. NOT NULL follows in a
# later deploy (doc/database-migrations.md).
Sequel.migration do
  # [table, parent table, foreign key to the parent], parents first so the
  # backfill can read each parent's freshly filled column.
  children = [
    %i[date_polls events event_id],
    %i[date_ranges date_polls date_poll_id],
    %i[votes date_ranges date_range_id],
    %i[attendances events event_id],
    %i[task_items task_lists task_list_id],
    %i[expenses events event_id],
    %i[expense_participants expenses expense_id],
    %i[settlements events event_id],
    %i[settlement_transfers settlements settlement_id],
    %i[chore_rosters events event_id],
    %i[chores chore_rosters chore_roster_id],
    %i[chore_assignments chores chore_id]
  ]

  up do
    run <<~SQL
      CREATE FUNCTION set_workspace_id_from_parent() RETURNS trigger AS $$
      BEGIN
        IF NEW.workspace_id IS NULL THEN
          EXECUTE format('SELECT workspace_id FROM %I WHERE id = $1', TG_ARGV[0])
            INTO NEW.workspace_id
            USING (to_jsonb(NEW) ->> TG_ARGV[1])::uuid;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    SQL

    children.each do |table, parent, foreign_key|
      alter_table(table) do
        # CASCADE mirrors the parent chain, which already cascades from the
        # workspace down.
        add_foreign_key :workspace_id, :workspaces, type: :uuid, on_delete: :cascade
        # Small tables; plain index creation per the 020/023 precedent.
        add_index :workspace_id # rubocop:disable Sequel/ConcurrentIndex
      end

      # The updated_at triggers fire on every UPDATE; left on, the backfill
      # would make clients refetch every row for a column they never see.
      # USER leaves the internal foreign-key triggers alone.
      run "ALTER TABLE #{table} DISABLE TRIGGER USER"
      run <<~SQL
        UPDATE #{table} child
        SET workspace_id = parent.workspace_id
        FROM #{parent} parent
        WHERE parent.id = child.#{foreign_key}
          AND child.workspace_id IS NULL
      SQL
      run "ALTER TABLE #{table} ENABLE TRIGGER USER"

      run <<~SQL
        CREATE TRIGGER #{table}_set_workspace_id
        BEFORE INSERT ON #{table}
        FOR EACH ROW EXECUTE FUNCTION set_workspace_id_from_parent('#{parent}', '#{foreign_key}')
      SQL
    end
  end

  down do
    children.reverse_each do |table, _parent, _foreign_key|
      run "DROP TRIGGER #{table}_set_workspace_id ON #{table}"
      alter_table(table) do
        drop_column :workspace_id
      end
    end
    run "DROP FUNCTION set_workspace_id_from_parent()"
  end
end
