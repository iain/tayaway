# frozen_string_literal: true

# Sync Engine v2 (SYNC-G-315): a member object is serialised from its
# membership and its user's row, so a change to the user's row changes their
# member in every workspace. Services that wrote the row had to announce
# each member themselves, and a write that forgot left the member's
# updatedAt newer than any entry the change log had for it.
#
# The users row's updated_at moves on every update (update_users_updated_at), so
# reading it touches the memberships on any change, as 062 does for the
# other derived fields.
Sequel.migration do
  up do
    run <<~SQL
      CREATE TRIGGER users_touch_workspace_memberships
      AFTER INSERT OR UPDATE OR DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION sync_touch_derived_change('workspace_memberships', 'user_id:id', 'updated_at')
    SQL
  end

  down do
    run "DROP TRIGGER users_touch_workspace_memberships ON users"
  end
end
