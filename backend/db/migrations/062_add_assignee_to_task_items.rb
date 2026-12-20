# frozen_string_literal: true

# Who a task is for, and who ticked it off (doc/tasks/scope.md). The
# assignee must be a member of the task's workspace, whatever writes the row:
# someone who isn't one is dropped on the way in (the services check first;
# this covers a removal between their check and the write), and someone who
# leaves drops off its tasks. Who completed a task stays: it's history.
Sequel.migration do
  up do
    run <<~SQL
      ALTER TABLE task_items
        ADD COLUMN assignee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN completed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

      CREATE INDEX task_items_assignee_user_id_index ON task_items (assignee_user_id);
      CREATE INDEX task_items_completed_by_user_id_index ON task_items (completed_by_user_id);

      -- FOR SHARE holds off a removal of that membership until this write
      -- commits; the removal's own trigger then sees the row and clears it
      CREATE FUNCTION keep_assignee_a_member() RETURNS trigger AS $$
      BEGIN
        IF NEW.assignee_user_id IS NOT NULL THEN
          PERFORM 1 FROM workspace_memberships
          JOIN task_lists ON task_lists.workspace_id = workspace_memberships.workspace_id
          WHERE task_lists.id = NEW.task_list_id
            AND workspace_memberships.user_id = NEW.assignee_user_id
          FOR SHARE OF workspace_memberships;
          IF NOT FOUND THEN
            NEW.assignee_user_id := NULL;
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER task_items_keep_assignee_a_member
        BEFORE INSERT OR UPDATE OF assignee_user_id, task_list_id ON task_items
        FOR EACH ROW EXECUTE FUNCTION keep_assignee_a_member();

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
      DROP TRIGGER task_items_keep_assignee_a_member ON task_items;
      DROP FUNCTION keep_assignee_a_member();
      ALTER TABLE task_items
        DROP COLUMN assignee_user_id,
        DROP COLUMN completed_by_user_id;
    SQL
  end
end
