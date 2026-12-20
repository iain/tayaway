# frozen_string_literal: true

# How a task repeats (doc/tasks/scope.md): `recurrence_rules` holds
# JSCalendar's recurrenceRules, at most one RecurrenceRule, and
# `repeat_from` is ours, "due" or "completion". Done, a repeating task stays
# as it is, without its rule, and the next one is a new row.
Sequel.migration do
  up do
    run <<~SQL
      ALTER TABLE task_items
        ADD COLUMN recurrence_rules jsonb,
        ADD COLUMN repeat_from text CHECK (repeat_from IN ('due', 'completion'));
    SQL
  end

  down do
    alter_table(:task_items) do
      drop_column :recurrence_rules
      drop_column :repeat_from
    end
  end
end
