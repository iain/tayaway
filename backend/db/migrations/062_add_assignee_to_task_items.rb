# frozen_string_literal: true

# Who a task is for, and who ticked it off (doc/tasks/scope.md). The
# assignee must be a member of the task's workspace: a person who leaves it
# drops off its tasks, whatever removes them. Who completed a task stays:
# it's history.
Sequel.migration do
  up do
    run <<~SQL
      ALTER TABLE task_items
        ADD COLUMN assignee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN completed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

      CREATE INDEX task_items_assignee_user_id_index ON task_items (assignee_user_id);

      CREATE FUNCTION unassign_departed_member() RETURNS trigger AS $$
      BEGIN
        UPDATE task_items SET assignee_user_id = NULL
        FROM task_lists
        WHERE task_lists.id = task_items.task_list_id
          AND task_lists.workspace_id = OLD.workspace_id
          AND task_items.assignee_user_id = OLD.user_id;
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER workspace_memberships_unassign_tasks
        AFTER DELETE ON workspace_memberships
        FOR EACH ROW EXECUTE FUNCTION unassign_departed_member();
    SQL
  end

  down do
    run <<~SQL
      DROP TRIGGER workspace_memberships_unassign_tasks ON workspace_memberships;
      DROP FUNCTION unassign_departed_member();
      ALTER TABLE task_items
        DROP COLUMN assignee_user_id,
        DROP COLUMN completed_by_user_id;
    SQL
  end
end
