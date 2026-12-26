# Sync Engine v2: protocol redesign

**Status: signed off 2026-11-28**, including the proposed answers to the open points at the end. **All five phases are built** and shipped as one release in December 2026; a later release dropped the old tables (`deleted_items`, `idempotency_keys`). Where the build differs from this plan (numbers given on first send, coalescing removed in C, the REST request kept with the command, replay per pending change, rejections committed), [findings.md](findings.md) says why. Answers the four connected one-way doors in the spec: the cursor (`OQ-1`), confirmation (`OQ-2`), overlay or replay (`OQ-3`) and retention (`OQ-14`). The four rows in [Answers](spec.md#answers) are _Decided_, and this document is the design behind them. "Today" means the engine before the redesign.

## Decisions

1. **Change log.** Every change to synced data is written to a per-scope log by database triggers, numbered at commit under a per-scope lock. The cursor is a position in that log.
2. **One read path.** The server pokes; each connection is brought up to date from its own cursor. Live updates and catch-up are the same query.
3. **Mutation numbers.** Each client numbers its mutations and sends them one at a time, in order. The server records the last one it processed per client and recognises every resend, however late.
4. **Confirmation by tag.** Log entries carry the mutation that caused them. A mutation is confirmed when the client receives its tagged changes, or an outcome saying it changed nothing or was rejected.
5. **Intents and replay.** Queued commands are stored as named intents with absolute arguments and base values. Local state is server state with pending intents replayed on top.
6. **Retention.** Mutation numbers live as long as the client is signed in. The log keeps the latest entry per object; deletion entries, and superseded entries that confirm a client's mutation, are kept 30 days.
7. **Five phases.** The first is additive and invisible to clients; the stored command format, the hardest door, comes last.

The decisions are connected: confirmation needs the log (to tag changes), replay needs confirmation (to know when to drop a pending intent), and retention follows from both (mutation numbers replace idempotency keys; the log replaces `deleted_items`).

## What it fixes

| Bug, as numbered in the original code review | Fixed by                                  | Phase |
| -------------------------------------------- | ----------------------------------------- | ----- |
| #1–#3 merged or cancelled commands           | Intents, no coalescing, mutation numbers  | D     |
| #4 409 treated as rejection                  | Per-client lock instead of 409            | C     |
| #5 429 not retryable                         | Same mutation number on every retry       | C     |
| #6 retry after key expiry                    | Mutation numbers without expiry           | C     |
| #7 no jitter                                 | Independent of this design; client change | any   |
| #8 full-sync cadence on the phone's clock    | Server decides, from the cursor           | B     |
| #9 rows from long transactions               | Numbering at commit                       | B     |
| #10 pending cleared by clock comparison      | Confirmation by tag                       | C     |

## 1. The change log (`OQ-1`)

### Scopes

A scope is what one sync request covers: `workspace:<id>` or `user:<id>`, the same split as today's topics and `WorkspaceSync`/`PersonalSync`. Each scope has its own counter, so writes in different workspaces never wait for each other.

Every synced table gets a `workspace_id` (or `user_id`) column, so the trigger can name the scope from the row itself; `workspaces` uses its own ID. Today 6 of the 19 synced tables have one; the other 12 reach their workspace through a parent, which a cascaded delete may already have removed. Adding the column is additive (backfill, then `NOT NULL` in a second deploy, per `doc/database-migrations.md`).

### Tables

```sql
sync_scopes  (scope text PRIMARY KEY, epoch uuid, seq bigint, horizon bigint)
sync_changes (scope text, seq bigint, object_type text, object_id uuid,
              op text,               -- 'upsert' | 'delete'
              client_id uuid NULL,   -- the mutation that caused it, if any
              mutation_id bigint NULL,
              PRIMARY KEY (scope, seq))
```

### Numbering at commit

A deferred constraint trigger (`DEFERRABLE INITIALLY DEFERRED`, `FOR EACH ROW`) on every synced table runs at commit time. It increments `sync_scopes.seq` for the row's scope, inserts the log entry, and calls `pg_notify('sync_changes', scope)`.

- **Commit order.** The counter update takes a row lock that is held until the transaction commits. A later writer to the same scope waits for it, so a higher number is always committed after a lower one. A reader that has seen number _n_ can never later find a committed change numbered below _n_. This is exactly what `updated_at` (stamped at transaction start, bug #9) and a plain sequence (assigned before commit) lack.
- **Short lock.** Because the trigger is deferred, the lock is taken at commit, not at the first write, so it is held for milliseconds.
- **Any writer.** Triggers capture changes from services, jobs, the admin site, migrations and `ON DELETE CASCADE` alike (`SYNC-G-310`).
- **Tags.** The mutation middleware sets `SET LOCAL sync.client_id` and `sync.mutation_id`; the trigger copies them into the entry.
- **Gaps are harmless.** A rolled-back transaction also rolls back its counter update, but nothing relies on numbers being consecutive (see the next section).

A test walks `ObjectRegistry` and fails for any synced table without the trigger or the scope column.

### Rejected alternatives

- **`xid8` read below the snapshot horizon:** sound, but delivery stalls behind any long or idle transaction, and it is harder to reason about.
- **Logical replication position** (PowerSync, Figma LiveGraph): commit-ordered and captures all writers, but needs a replication-slot consumer, and a stuck slot retains WAL on the single VPS. Worth revisiting if the per-scope lock ever shows contention.
- **Client view records** (Replicache row-version): handle visibility changes and deletions without tombstones, but store a view per client. A candidate for the _Visibility_ workstream, not for the cursor.

## 2. One read path: poke and pull

Today there are two paths that must agree: live broadcasts built from each NOTIFY, and timestamp-based catch-up. Replicache's model replaces both with one:

1. The trigger's `pg_notify('sync_changes', scope)` is a content-free poke. Postgres delivers identical notifications from one transaction only once, so a transaction pokes each scope it touched once.
2. Each worker debounces pokes per scope (about 50 ms), takes the connections subscribed to that scope, and groups them by the cursor it last sent them. Usually they all share one cursor.
3. For each group it runs one catch-up in a `REPEATABLE READ` snapshot: the latest log entry per object with `seq` above the cursor, the current rows for upserts, the scope's `seq` as the new cursor, and the requesting client's mutation outcomes (section 4). Rows are serialised per viewer, as today.
4. It sends `{ type: 'sync', scope, from, to, objects, deleted, mutations }`.

The client applies a message only if `from` equals its stored cursor, a string comparison that keeps the cursor opaque (`SYNC-G-318`). Otherwise it asks for a catch-up from its stored cursor. A reconnect is the same request. A lost poke is covered by the client asking on its existing ping tick if nothing arrived for a while.

| Guarantee                              | How                                                  |
| -------------------------------------- | ---------------------------------------------------- |
| `SYNC-G-302` misses nothing            | Numbering at commit                                  |
| `SYNC-G-304` live and catch-up agree   | They are the same query                              |
| `SYNC-G-307` transactions arrive whole | One snapshot per message                             |
| `SYNC-G-308` never moves backwards     | Messages chain by `from`/`to`                        |
| `SYNC-G-311` consistent prefix         | Rows, log and cursor read in one snapshot            |
| `SYNC-G-312` redelivery and gaps       | `from` mismatch triggers catch-up                    |
| `SYNC-G-316` cursor never ahead        | Client stores `to` only after persisting the payload |

### The cursor

An opaque string the server builds from a format version, the scope, the scope's epoch, the log number, the server times of the last full sync and of the next, a digest of the policy code, and the user's role in the workspace. The client stores it and sends it back.

- **Reset** (`SYNC-G-309`) when the epoch differs, the number is ahead of the scope's counter, or the number is below the scope's horizon (section 6). Also when the policy code or the user's role changed since, as permissions ride on every object (`SYNC-G-702`), when an operator asked for it (`SYNC-G-805`), and when the format version is another.
- **Epoch.** Restoring a backup reuses log numbers for different changes, so the restore runbook rotates every epoch, and every client resets.
- **Periodic full sync.** The server decides from the time inside the cursor, using only its own clock. This removes the phone's clock from the cadence (bug #8) without the client parsing anything.

Out of scope here: per-object visibility inside a workspace and scope membership changes stay as they are, and move to the _Visibility_ workstream (`SYNC-G-705`). Paging a large catch-up within one snapshot is a later, reversible addition.

## 3. Mutation numbers (`OQ-2`, part 1)

### On the client

- **Client ID:** a random UUID per local database (one per browser profile and user), created with the queue and replaced on sign-out or user switch (`SYNC-G-106`). With one shared queue across tabs (`OQ-7`), it is also one per device.
- **Mutation ID:** an integer, incremented for each queued command and stored with it (`SYNC-G-113`).
- **Headers:** every queued request carries `Sync-Client-ID` and `Sync-Mutation-ID`, identical on every resend (`SYNC-G-107`). `Sync-User-ID` names the user who made the change. A browser's session can become another user's before the page that sends the change finds out; the server then answers 409 with `Retry-After` and `Sync-Refused: another-user`, so the change is neither run as someone else nor lost (`SYNC-G-106`), and the client asks whose session it is.
- **One at a time, in order.** All mutations go through the queue, which sends the next only once the previous has an answer. The server treats any number at or below the last one it processed as already done, so a request that overtook an earlier one would make the earlier one look like a duplicate. Numbers may have gaps, for mutations undone before they were sent.
- **Retries.** Network failures, timeouts, 429, 502, 503 and 504 keep the command and retry it with the same number, honouring `Retry-After` (bug #5, `SYNC-G-104`). So does any other 5xx, but only three times, over about 35 seconds. The error can be passing, but if the change itself makes the server fail, it would hold up every later one for good, so it is then undone and reported as a rejection.

### On the server

A middleware takes over from `Idempotency` for requests with these headers. In one transaction:

1. Lock the client's row in `sync_clients (client_id, user_id, last_mutation_id)`, creating it if missing. A client ID that belongs to another user is refused.
2. **Duplicate** (number ≤ `last_mutation_id`): answer with the stored outcome. A resend of a request still in progress waits on the lock and then lands here, so there is no 409 (bug #4).
3. **New:** run the route inside a savepoint, with the `sync.*` settings for the trigger.
   - On success, set `last_mutation_id` and record the outcome: the scopes it touched, or "no changes".
   - On a rejection (4xx), roll back the savepoint, then still set `last_mutation_id` and record the rejection with its reason.
4. Side effects outside the database (email, push) run after commit, and only for a newly applied mutation (`SYNC-G-109`).

Outcomes stay in `sync_mutation_outcomes` until the client acknowledges them with `Sync-Acked-Mutation-ID` on a later request or catch-up.

## 4. Confirmation (`OQ-2`, part 2)

A pending mutation is confirmed when the client has received server state that includes it (`SYNC-G-403`):

- **Changed something:** a sync message for each scope in its outcome contains changes tagged with its number.
- **Changed nothing, or rejected:** the outcome says so.

The outcome arrives in the HTTP response; if that was lost, a resend returns it as a duplicate, and catch-up includes outstanding outcomes for the requesting client. Each mutation is confirmed on its own: replay keeps the others correct, so no "everything up to _n_" rule is needed.

A reset is the exception. It carries no tagged changes, only the scope's state, which includes every mutation the server has processed from the client: they apply in order, so a reset says how far with `confirmedUpTo`, the client's last processed number; a first load split in two (`SYNC-G-204`) carries it on both parts. The client needs it for a create it sent but never heard back about: missing once the whole load has applied, it is still on its way if its number is above `confirmedUpTo`, and was deleted since if not. The first part alone proves nothing, since the second may carry it. Without it the client kept such an object until the resend's answer, while a catch-up removed it at once (found 2026-12-09 by the history simulation, `SYNC-G-304`).

The same goes for a tagged change that names the client's create without its object: the server kept another object instead, as it does for a second response of one person to an event. The client then drops its own, once no later change to it is waiting.

If a mutation's outcome names a scope but no tagged change arrives within the `OQ-6` bound, the client asks for a catch-up (`SYNC-G-407`).

## 5. Intents and replay (`OQ-3`)

### The stored command format

This is the hardest door: deployed clients keep queued commands across updates (`SYNC-G-101`, `SYNC-G-807`).

```ts
type StoredCommand = {
  id: string // local key
  clientId: string
  mutationId: number
  userId: string
  name: string // 'taskItem.update'
  version: number // of this intent's argument shape
  args: unknown // absolute values: 'completed: true', never 'toggle'
  base: Record<string, unknown> // touched fields as the user saw them (SYNC-G-408)
  protocolVersion: number
  createdAt: number // display only
}
```

Each intent is registered once in client code, `{ name, version, apply(view, args), request(args) }`:

- `apply` writes the intent's effect into local state. It is deterministic, and IDs come from `args` (`SYNC-G-405`).
- `request` builds the REST call.

The server's REST endpoints stay as they are; replacing the 55 `enqueue` call sites with intents is client work.

### Local state

The pool keeps two layers:

- **Server state:** persisted, and changed only by sync messages.
- **Local state:** server state with every pending intent applied in order.

Local state is recomputed when server state or the queue changes (`SYNC-G-404`). A confirmed or rejected intent drops out of the replay; a rejected one is reported (`OQ-9`). The overlay machinery (`pendingUpdates`, timestamp checks, `tempObjectIds`, `pendingDestroyIds`) goes away. Coalescing goes too: it saved requests at the cost of bugs #1–#3.

### Upgrades

- An intent name and version is never removed while a supported client version may have queued it.
- A new version of an intent ships with an upgrade function from the previous one.
- Commands queued in today's format (a method, path and body) replay through a `legacy.request` intent: sent unchanged, with their local effect kept as today's overlay until confirmed.

## 6. Retention (`OQ-14`)

| What                                            | Kept                                                                                                                                           | Beyond it                                                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `sync_clients` (mutation numbers)               | While the client is signed in; removed at sign-out once its queue is empty, and with the account                                               | Nothing expires by time, so a retry after any offline period is recognised (bug #6, `SYNC-G-803`)                                     |
| `sync_mutation_outcomes`                        | Until the client acknowledges them                                                                                                             | Not applicable                                                                                                                        |
| Log upsert entries                              | The latest per object; a periodic job deletes superseded ones                                                                                  | Never expire                                                                                                                          |
| Superseded entries carrying a client's mutation | 30 days, unless a newer entry for the object carries the same mutation; a pull confirms mutations from the entries in its range (`SYNC-G-403`) | As for delete entries: the `horizon` moves past them, and the reset an older cursor gets confirms every mutation                      |
| Log delete entries                              | 30 days                                                                                                                                        | The scope's `horizon` records the highest removed number; an older cursor gets a reset, and pending intents replay on the fresh state |
| `idempotency_keys`                              | Unused from launch, since nothing sends the header once queued commands carry mutation numbers; dropped in the release after                   | Not applicable                                                                                                                        |

Compaction is safe: a compacted range is delivered as a whole in one snapshot, so the client lands on a real server state and only skips states in between.

Why 30 days: today's window is 7, and shortening a window is the one-way part (clients already beyond it can't be helped), while lengthening is free. With replay, a reset costs bandwidth, not work. Start at 30 days and lengthen if the reset metrics (`SYNC-G-1101`) say so.

## Shipping

| Phase | Change                                                                                                                                                                                  | Fixes           | Reversible?                             |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------- |
| A     | Scope columns and backfill; `sync_scopes`, `sync_changes`, triggers, compaction job. A differential test shows log-based catch-up equals today's `WorkspaceSync`. Invisible to clients. | none            | Yes: drop the tables                    |
| B     | Poke and pull with opaque cursors, as protocol version 3. Older clients keep the timestamp path until `MIN_SUPPORTED_VERSION` reaches 3.                                                | #8, #9          | Yes, while both paths run               |
| C     | Client and mutation IDs, the middleware, outcomes, one mutation in flight, confirmation by tag                                                                                          | #4, #5, #6, #10 | Mostly: the headers become protocol     |
| D     | Intents and replay; coalescing removed; call sites converted                                                                                                                            | #1, #2, #3      | **No:** the command format is permanent |
| E     | Retire the timestamp path, `OVERLAP`, `deleted_items` and `Idempotency` for queued routes                                                                                               | none            | Not needed                              |

## Risks

Performance is watched in operation (`SYNC-G-1101` metrics: lock waits, catch-up and trigger timings, replay time on clients) rather than benchmarked up front.

- **Commits in one workspace serialise.** Negligible for households and small groups; lock waits are measured (`SYNC-G-1101`). Logical replication is the escape hatch.
- **Bursts are slower with one mutation in flight.** Noticeable only on high latency with many quick edits. A batch endpoint that takes several mutations in order is a later, reversible remedy.
- **Replay cost grows with the queue.** Full replay is simplest; replaying only the objects affected is a later optimisation once measured.
- **A synced table without a trigger** silently stops syncing; the registry test catches it.
- **The restore runbook** must rotate epochs; otherwise clients can skip changes after a restore.

## Open points

Accepted as proposed at sign-off:

1. **Scopes:** workspace and user, as today. Finer scopes (per event) would make visibility easier later but multiply cursors.
2. **One mutation in flight per client:** the simplest way to keep numbers in order. The alternative is the server requiring exactly the next number, which needs the client to declare skipped ones.
3. **30 days for deletion entries.**
4. **Server writes after the response** (a background job started by a mutation): should they carry the mutation's tag, keeping it pending until the job has run? Proposed: yes, for jobs that change synced data on the user's behalf.
5. **Undo-window deletes** (`useUndoDelete`) live only in memory for 5 seconds. Proposed: queue the intent immediately with a send-after time, so a reload keeps it; undo removes it before it is sent.
