# frozen_string_literal: true

# Sync Engine v2 (doc/sync/protocol-redesign.md, section 1): every change to
# synced data is written to a per-scope log, numbered at commit.
#
# A workspace row is also logged in each member's user scope: its list shows
# every workspace the user belongs to, so a rename reaches members looking
# elsewhere. A membership change logs the workspace row in the member's scope
# too: a new member needs the workspace itself in their list, and one who
# leaves needs it gone. That also covers a deleted workspace, which may have
# lost its memberships to the cascade by the time its own deferred trigger
# runs.
Sequel.migration do
  # [table, registry key, how the row names its scope]
  #   workspace:  workspace:<workspace_id>
  #   self:       workspace:<id> and each member's user:<id> (the workspaces table)
  #   user:       user:<user_id>
  #   membership: both, so a user hears about being added or removed
  synced = [
    %w[events event workspace],
    %w[workspaces workspace self],
    %w[workspace_memberships member membership],
    %w[date_polls date_poll workspace],
    %w[date_ranges date_range workspace],
    %w[votes vote workspace],
    %w[attendances attendance workspace],
    %w[guests guest workspace],
    %w[task_lists task_list workspace],
    %w[task_items task_item workspace],
    %w[expenses expense workspace],
    %w[settlements settlement workspace],
    %w[settlement_transfers settlement_transfer workspace],
    %w[chore_rosters chore_roster workspace],
    %w[chores chore workspace],
    %w[chore_assignments chore_assignment workspace],
    %w[workspace_invites workspace_invite workspace],
    %w[expense_participants expense_participant workspace],
    %w[notifications notification user]
  ]

  up do
    run <<~SQL
      CREATE TABLE sync_scopes (
        scope   text PRIMARY KEY,
        -- Rotated by the restore runbook: a restored backup reuses numbers
        -- for different changes, so every cursor must reset.
        epoch   uuid NOT NULL DEFAULT gen_random_uuid(),
        seq     bigint NOT NULL DEFAULT 0,
        -- Highest number compaction removed a deletion entry at; an older
        -- cursor can't be brought up to date and resets.
        horizon bigint NOT NULL DEFAULT 0
      );

      CREATE TABLE sync_changes (
        scope       text NOT NULL,
        seq         bigint NOT NULL,
        object_type text NOT NULL,
        object_id   uuid NOT NULL,
        op          text NOT NULL CHECK (op IN ('upsert', 'delete')),
        -- The mutation that caused the change, if a client sent one
        client_id   uuid,
        mutation_id bigint,
        changed_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (scope, seq)
      );

      -- Compaction keeps the latest entry per object
      CREATE INDEX sync_changes_object ON sync_changes (scope, object_type, object_id, seq);

      -- Findable tells "gone" from "not found" by looking up an object's
      -- deletion without knowing its scope, which the index above can't serve
      CREATE INDEX sync_changes_deletions ON sync_changes (object_id, object_type) WHERE op = 'delete';

      -- The row lock on the scope's counter is held until commit, so a
      -- later writer to the same scope waits: a higher number is always
      -- committed after a lower one.
      CREATE FUNCTION sync_next_seq(target text) RETURNS bigint AS $$
      DECLARE
        allocated bigint;
      BEGIN
        INSERT INTO sync_scopes (scope, seq) VALUES (target, 1)
        ON CONFLICT (scope) DO UPDATE SET seq = sync_scopes.seq + 1
        RETURNING seq INTO allocated;
        RETURN allocated;
      END;
      $$ LANGUAGE plpgsql;

      CREATE FUNCTION sync_scopes_of(row_data jsonb, kind text) RETURNS text[] AS $$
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

      CREATE FUNCTION sync_log_entry(target text, object_type text, object_id uuid, op text) RETURNS void AS $$
      BEGIN
        IF target IS NULL THEN
          RAISE EXCEPTION 'sync change log: % % has no scope', object_type, object_id;
        END IF;
        INSERT INTO sync_changes (scope, seq, object_type, object_id, op, client_id, mutation_id)
        VALUES (
          target,
          sync_next_seq(target),
          object_type,
          object_id,
          op,
          NULLIF(current_setting('sync.client_id', true), '')::uuid,
          NULLIF(current_setting('sync.mutation_id', true), '')::bigint
        );
        -- Content-free poke; Postgres delivers duplicates from one
        -- transaction once.
        PERFORM pg_notify('sync_changes', target);
      END;
      $$ LANGUAGE plpgsql;

      -- TG_ARGV: registry key, scope kind (see the migration).
      CREATE FUNCTION sync_log_change() RETURNS trigger AS $$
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

    # Deferred to commit, so the counter's row lock is held for the commit
    # only, not from the first write.
    synced.each do |table, key, kind|
      run <<~SQL
        CREATE CONSTRAINT TRIGGER #{table}_sync_change
        AFTER INSERT OR UPDATE OR DELETE ON #{table}
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION sync_log_change('#{key}', '#{kind}')
      SQL
    end
  end

  down do
    synced.each do |table, _key, _kind|
      run "DROP TRIGGER #{table}_sync_change ON #{table}"
    end
    run <<~SQL
      DROP FUNCTION sync_log_change();
      DROP FUNCTION sync_log_entry(text, text, uuid, text);
      DROP FUNCTION sync_scopes_of(jsonb, text);
      DROP FUNCTION sync_next_seq(text);
      DROP TABLE sync_changes;
      DROP TABLE sync_scopes;
    SQL
  end
end
