# frozen_string_literal: true

# A task's due date, after JSCalendar's Task (doc/tasks/scope.md): `due` is a
# LocalDateTime, a wall-clock time without a zone, read in the workspace's
# time zone. `show_without_time` marks a due date with no time of day, its
# time then midnight.
Sequel.migration do
  up do
    run <<~SQL
      ALTER TABLE task_items
        ADD COLUMN due timestamp without time zone,
        ADD COLUMN show_without_time boolean NOT NULL DEFAULT false
    SQL
  end

  down do
    alter_table(:task_items) do
      drop_column :due
      drop_column :show_without_time
    end
  end
end
