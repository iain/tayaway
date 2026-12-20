# frozen_string_literal: true

# A person's reminder on a task, after JSCalendar's Alert
# (doc/tasks/scope.md). It belongs to the person who set it and syncs in
# their own scope only. `trigger` is a JSCalendar OffsetTrigger, an offset
# from the task's `due`.
#
# The (workspace_id, user_id) key points at the membership, so a person who
# leaves a workspace loses their reminders in it, whatever removes them.
Sequel.migration do
  up do
    run <<~SQL
      CREATE TABLE task_alerts (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id      uuid NOT NULL,
        workspace_id uuid NOT NULL,
        task_item_id uuid NOT NULL REFERENCES task_items(id) ON DELETE CASCADE,
        trigger      jsonb NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at   timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (workspace_id, user_id)
          REFERENCES workspace_memberships (workspace_id, user_id) ON DELETE CASCADE,
        UNIQUE (task_item_id, user_id)
      );

      CREATE INDEX task_alerts_user_id_index ON task_alerts (user_id);
      CREATE INDEX task_alerts_workspace_id_index ON task_alerts (workspace_id);

      CREATE TRIGGER update_task_alerts_updated_at
        BEFORE UPDATE ON task_alerts
        FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

      CREATE CONSTRAINT TRIGGER task_alerts_sync_change
        AFTER INSERT OR UPDATE OR DELETE ON task_alerts
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION sync_log_change('task_alert', 'user');
    SQL
  end

  down do
    drop_table(:task_alerts)
  end
end
