# Migration Safety Guide

A deploy runs the migrations with the new image, **before** the app restarts. This means the
old version of the code is still serving live traffic when the migration executes.

Destructive schema changes (dropping columns, adding NOT NULL constraints, renaming)
will break the running old code. All migrations must be **additive**.

## The Golden Rule

> A migration must not remove or constrain anything that old code depends on.

## Safe operations (additive)

These are safe to run while old code is serving traffic:

- Adding a nullable column
- Adding a new table
- Adding an index (use `CONCURRENTLY` for large tables — but note RuboCop's
  `Sequel/ConcurrentIndex` cop; disable it with a rubocop comment in migrations)
- Backfilling data in new nullable columns
- Adding a foreign key with `ON DELETE SET NULL` or `ON DELETE CASCADE`
- Adding a column with a default value

## Unsafe operations (destructive)

These break old code if done in a single deploy:

| Operation                                  | Why it breaks                                 |
| ------------------------------------------ | --------------------------------------------- |
| `drop_column`                              | Old code still tries to read/write the column |
| `set_column_not_null` on existing rows     | Old code may insert rows without the column   |
| `rename_column` / `rename_table`           | Old code references the old name              |
| `drop_table`                               | Old code still queries the table              |
| Adding a NOT NULL column without a default | INSERT from old code will fail                |

## Two-Deploy Pattern for Destructive Changes

When you need to remove or constrain something, split it across two deploys.

**Deploy 1 — Remove from code, keep in DB:**

- Stop reading/writing the column in application code
- Do not write a migration yet

**Deploy 2 — Remove from DB:**

- Write a migration to drop the column/table
- Old code no longer references it, so the migration is safe

### Example: Dropping a column

**Deploy 1 migration** — none needed. Just remove references from code.

**Deploy 2 migration:**

```ruby
Sequel.migration do
  up do
    alter_table(:events) do
      drop_column :legacy_field
    end
  end

  down do
    alter_table(:events) do
      add_column :legacy_field, :text
    end
  end
end
```

### Example: Adding a NOT NULL column

**Deploy 1 migration** — add as nullable:

```ruby
Sequel.migration do
  up do
    alter_table(:events) do
      add_column :status, :text  # nullable — safe while old code runs
    end
  end

  down do
    alter_table(:events) do
      drop_column :status
    end
  end
end
```

**Then backfill** (can be in the same migration or a separate one):

```ruby
run "UPDATE events SET status = 'active' WHERE status IS NULL"
```

**Deploy 2 migration** — add the constraint once code always sets the value:

```ruby
Sequel.migration do
  up do
    alter_table(:events) do
      set_column_not_null :status
    end
  end

  down do
    alter_table(:events) do
      set_column_allow_null :status
    end
  end
end
```

## Constraining a new column in one deploy

Adding a column, backfilling it and making it `NOT NULL` in one migration is safe
only if old code can't insert a row without it. Old code doesn't know the column,
so on a table it writes to, every insert fails from the migration until the app
has restarted. Backfilling doesn't help: it covers the rows that exist, not the
ones still to come.

It is safe when the table itself is new in the same deploy. Otherwise use a
default, or let the database fill the column: `056_add_workspace_id_to_synced_tables.rb`
adds a `BEFORE INSERT` trigger that does so for rows old code inserts, and leaves
the column nullable until a later deploy.

## Rolling back a deploy

When a new release fails its health check, the server restarts the previous one,
which runs `db:migrate` again with its own, older files. The database is then ahead
of those files, so the task skips the migrations with a message and leaves the
schema as it is. The previous release has to work on the newer schema, which is the
same thing the golden rule asks for.

That doesn't hold for a release from before Deploy 1 of a two-deploy sequence: once
Deploy 2 has run, such a release starts but fails on what was dropped. So let Deploy 1
reach production before merging Deploy 2, or an automatic rollback can go back too far.

The admin site's SQLite store does the same when it is first used. Outside production,
a database that is ahead is still an error: another branch migrated it, so this
branch's own migrations may be missing. Reset it with `mise run db:reset`.

## PR Checklist for Migrations

Before merging a PR that includes a migration, verify:

- [ ] No `drop_column`, `drop_table`, or `rename_column`/`rename_table` unless this is
      Deploy 2 of a two-deploy sequence
- [ ] No `set_column_not_null` on a column that old code might not populate
- [ ] New NOT NULL columns have a `default:` value, or belong to a table that is new
      in the same deploy
- [ ] Indexes on large tables use `CONCURRENTLY` (with the rubocop disable comment)
