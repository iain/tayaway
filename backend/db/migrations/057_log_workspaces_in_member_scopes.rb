# frozen_string_literal: true

# Sync Engine v2, phase B: a client follows its own user scope plus the
# workspace it is looking at, but its workspace list shows every workspace
# it belongs to. A workspace row change is therefore also logged in each
# member's user scope, so a rename reaches members looking elsewhere.
#
# Likewise a membership change logs the workspace row in the member's scope:
# a new member needs the workspace itself in their list, and one who leaves
# needs it gone. That also covers a deleted workspace, which may have lost
# its memberships to the cascade by the time its own deferred trigger runs.
Sequel.migration do
  up do
    run <<~SQL
      CREATE OR REPLACE FUNCTION sync_log_change() RETURNS trigger AS $$
      DECLARE
        object_type text := TG_ARGV[0];
        kind text := TG_ARGV[1];
        new_scopes text[] := '{}';
        old_scopes text[] := '{}';
        target text;
      BEGIN
        IF TG_OP <> 'DELETE' THEN
          new_scopes := sync_scopes_of(to_jsonb(NEW), kind);
        END IF;
        IF TG_OP <> 'INSERT' THEN
          old_scopes := sync_scopes_of(to_jsonb(OLD), kind);
        END IF;

        FOREACH target IN ARRAY new_scopes LOOP
          PERFORM sync_log_entry(target, object_type, NEW.id, 'upsert');
        END LOOP;
        -- A row that left a scope (deleted, or moved) is a deletion there
        FOREACH target IN ARRAY old_scopes LOOP
          IF NOT target = ANY (new_scopes) THEN
            PERFORM sync_log_entry(target, object_type, OLD.id, 'delete');
          END IF;
        END LOOP;

        IF kind = 'membership' AND TG_OP = 'INSERT' THEN
          PERFORM sync_log_entry('user:' || NEW.user_id, 'workspace', NEW.workspace_id, 'upsert');
        ELSIF kind = 'membership' AND TG_OP = 'DELETE' THEN
          PERFORM sync_log_entry('user:' || OLD.user_id, 'workspace', OLD.workspace_id, 'delete');
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    SQL

    run <<~SQL
      CREATE OR REPLACE FUNCTION sync_scopes_of(row_data jsonb, kind text) RETURNS text[] AS $$
      BEGIN
        IF kind = 'self' THEN
          RETURN ARRAY['workspace:' || (row_data ->> 'id')] || ARRAY(
            SELECT 'user:' || user_id
            FROM workspace_memberships
            WHERE workspace_id = (row_data ->> 'id')::uuid
            ORDER BY user_id
          );
        ELSIF kind = 'user' THEN
          RETURN ARRAY['user:' || (row_data ->> 'user_id')];
        ELSIF kind = 'membership' THEN
          RETURN ARRAY['workspace:' || (row_data ->> 'workspace_id'),
                       'user:' || (row_data ->> 'user_id')];
        ELSE
          RETURN ARRAY['workspace:' || (row_data ->> 'workspace_id')];
        END IF;
      END;
      $$ LANGUAGE plpgsql STABLE;
    SQL
  end

  down do
    run <<~SQL
      CREATE OR REPLACE FUNCTION sync_log_change() RETURNS trigger AS $$
      DECLARE
        object_type text := TG_ARGV[0];
        kind text := TG_ARGV[1];
        new_scopes text[] := '{}';
        old_scopes text[] := '{}';
        target text;
      BEGIN
        IF TG_OP <> 'DELETE' THEN
          new_scopes := sync_scopes_of(to_jsonb(NEW), kind);
        END IF;
        IF TG_OP <> 'INSERT' THEN
          old_scopes := sync_scopes_of(to_jsonb(OLD), kind);
        END IF;
        FOREACH target IN ARRAY new_scopes LOOP
          PERFORM sync_log_entry(target, object_type, NEW.id, 'upsert');
        END LOOP;
        FOREACH target IN ARRAY old_scopes LOOP
          IF NOT target = ANY (new_scopes) THEN
            PERFORM sync_log_entry(target, object_type, OLD.id, 'delete');
          END IF;
        END LOOP;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    SQL

    run <<~SQL
      CREATE OR REPLACE FUNCTION sync_scopes_of(row_data jsonb, kind text) RETURNS text[] AS $$
      BEGIN
        IF kind = 'self' THEN
          RETURN ARRAY['workspace:' || (row_data ->> 'id')];
        ELSIF kind = 'user' THEN
          RETURN ARRAY['user:' || (row_data ->> 'user_id')];
        ELSIF kind = 'membership' THEN
          RETURN ARRAY['workspace:' || (row_data ->> 'workspace_id'),
                       'user:' || (row_data ->> 'user_id')];
        ELSE
          RETURN ARRAY['workspace:' || (row_data ->> 'workspace_id')];
        END IF;
      END;
      $$ LANGUAGE plpgsql IMMUTABLE;
    SQL
  end
end
