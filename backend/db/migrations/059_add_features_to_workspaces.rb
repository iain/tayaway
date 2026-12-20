# frozen_string_literal: true

# The areas a workspace uses (doc/tasks/scope.md): a workspace can be just a
# shared task list, without event planning. Every existing workspace keeps
# both; the default also covers inserts from code deployed before this.
Sequel.migration do
  up do
    run <<~SQL
      ALTER TABLE workspaces
        ADD COLUMN features text[] NOT NULL DEFAULT '{events,tasks}'
    SQL
  end

  down do
    alter_table(:workspaces) { drop_column :features }
  end
end
