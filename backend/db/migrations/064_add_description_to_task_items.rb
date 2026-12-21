# frozen_string_literal: true

# A task's note: JSCalendar's `description`, plain text
# (doc/tasks/task-sheet-and-planned.md)
Sequel.migration do
  change do
    alter_table(:task_items) do
      add_column :description, :text
    end
  end
end
