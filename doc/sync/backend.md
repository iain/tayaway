# Sync on the backend

How the Ruby backend gets changes to clients: a per-scope change log that the database writes, and pulls that read it. [frontend.md](frontend.md) covers the other half; the design and its reasons are in [protocol-redesign.md](protocol-redesign.md).

## The contract in one sentence

Services change rows; the database records every change, so a service has nothing to announce, except a row whose data didn't change but whose permissions did.

## The pieces

```
service ─► INSERT/UPDATE/DELETE ─► deferred trigger at COMMIT
                                     │  sync_changes (scope, seq, object, op, mutation tag)
                                     │  pg_notify('sync_changes', scope)
                                     ▼
                              Listener (LISTEN, per worker)
                                     │
                              SyncPoker ─► connections following that scope
                                     │
                              PullDelivery ─► Sync::Pull(cursor) ─► WebSocket
```

- **Change-log triggers** (migrations 056–057): every synced table has a deferred constraint trigger, `<table>_sync_change`, that writes one entry per scope the row is in, numbered at commit by `sync_scopes`. A row that leaves a scope, by deletion or by moving, is a deletion entry there; FK cascades fire it too. Workspace rows go in `workspace:<id>`, per-user rows (notifications) in `user:<id>`, and memberships in both. `spec/lib/sync/change_log_coverage_spec.rb` fails for a registry entry without a trigger.
- **`ObjectRegistry`** (`app/object_registry.rb`): what's syncable. Each entry binds a registry key (`"task_item"`) to a model, a client `objectType` (`"taskItem"`), a serializer, a policy, an `audience` (`:workspace` or `:user`) and merge rules. A type whose snapshot holds only the newest objects is also marked `windowed`, which leaves it out of the divergence checksum; clients leave the same types out by name.
- **`Sync::Pull`** (`app/services/sync/pull.rb`): answers a pull for one scope from an opaque cursor (`Sync::Cursor`): the log entries after it, collapsed per object and serialized for the member, or a reset (`Sync::WorkspaceSync`, `Sync::PersonalSync`) when the cursor is too old, from another epoch, or from before a change of a policy or of the user's role in the workspace.
- **`Sync::ForceReset`** (`app/services/sync/force_reset.rb`): makes clients reset on their next sync (`SYNC-G-805`), for example after fixing a bug that left bad data on clients. Run from the console: `.workspace(id)`, `.user(id)` and `.everyone` rotate the epochs of those scopes; `.protocol(version)` resets only the clients that last connected with that protocol version (recorded on `sync_clients` at each pull), in every scope their user syncs, and is due for every tab whose last full sync, which its cursor names, was before that (`sync_clients.reset_at`). Each pokes the scopes, so connected clients reset at once; pending work is kept (`SYNC-G-801`).
- **`Listener`, `SyncPoker`, `PullDelivery`** (`app/websocket/`): one fiber per worker listens for pokes and pulls on behalf of each connection that follows the scope, from the cursor last sent to it. See [falcon-architecture.md](../falcon-architecture.md) for the fiber model.
- **`PoolSerializer` and `PermissionAttacher`**: build the `{ objects: [...] }` payload and stamp each object with the member's `permissions`.
- **`Sync::CompactChangeLog`**: keeps the latest entry per object, and deletion entries for 30 days. `Findable` reads those to answer 410 instead of 404 for an object that was deleted.

## Writing a service that mutates a syncable object

Change the rows in a transaction. That's all for creates, updates and deletes, cascades included: the triggers log every row the statement touches, with the request's mutation tag.

The one exception is a row whose own data didn't change but whose permissions or derived fields did, because they're computed from other rows (a predecessor settlement after a delete, a date poll when its options change). Clients only hear about rows in the log, so announce it:

```ruby
Broadcaster.object_changed("settlement", predecessor_id)
```

That touches the row's `updated_at`, which logs it and makes clients accept the new copy. Announcing a row that did change is harmless.

A queued request already runs in a transaction, `SyncMutation`'s, which also records its answer. A service that raises `Sequel::Rollback` to refuse needs `DB.transaction(savepoint: true)`; otherwise it undoes that one too, and the client gets an empty 404 instead of the reason.

The response still lists what a mutation deleted (`{ deleted: [...] }`) for the client that made it, including the cascaded children, so it doesn't have to rely on its local cascade rule.

## Adding a new syncable object type

1. Add a row to `ObjectRegistry::TYPES` with the model, serializer, policy, and `audience` (`:workspace` by default; `:user` for per-recipient types).
2. Give the table a `workspace_id` (or `user_id` for user audience) and a change-log trigger, in an additive migration; `061_create_task_alerts.rb` shows both for a new table. The coverage spec checks both.
3. **Workspace audience only:** implement `<Model>.changed_since(workspace_id, since)`; `WorkspaceSync` builds resets with it.
4. Implement `<Model>Serializer.serialize_batch` (or extend `PoolObjectSerializer` if it fits).
5. Implement `<Model>Policy` with at least the actions your routes enforce ([authorization.md](../authorization.md)). User-audience types may set `policy: nil`.
6. Bump `CACHE_VERSION` in `frontend/src/api/poolDb.ts` if the wire shape changes. A policy change needs nothing: cursors carry a digest of the policy code, so a deploy that changes one resets every client. So does a new `Sync::Cursor::VERSION`: cursors of an earlier version are not read.
7. Add a `CASCADE_RULES` entry in `frontend/src/stores/objectPool.ts` if the new type is a parent.
8. Add the type to `frontend/src/types/pool.ts`.

## After restoring a database backup

A restore reuses log numbers for different changes, so clients would trust cursors that no longer mean the same. Rotate every epoch, which resets them all (`Sync::ForceReset.everyone` in the console, or `UPDATE sync_scopes SET epoch = gen_random_uuid()`). Their pending work is kept.
