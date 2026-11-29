# Sync Engine v2: findings

Things learned while building Sync Engine v2 that aren't obvious from the code, the [spec](spec.md) or the commit history: surprises, trade-offs and decisions made along the way. Newest workstream last.

## Queue and durability (workstream 1)

### Session expiry and user switches

- **Keeping the queue requires keeping the owner marker.** The session teardown runs `localStorage.clear()`, which also removed `tayaway_last_user_id`. With the queue kept but the marker gone, the next sign-in couldn't tell whose queue it was, so a different user would have replayed it under their own session. Teardown with `keepQueue` now puts the marker back.
- **Nobody can confirm discarding a previous account's queue.** `SYNC-G-106` wants the user told and asked before their changes are dropped. When the session expired and someone *else* signs in, the owner isn't there to ask. The new user is shown a count ("3 unsent changes from the account previously signed in on this device were discarded"): no content, so nothing private leaks, but the loss isn't silent (`SYNC-G-103`). Keeping the queue until the owner returns was the alternative, but it leaves their data readable on a shared device.
- **Session expiry still wipes the pool cache.** Only the queue survives. After signing in again the pool is fetched fresh and the queue replays on top of it. Queued optimistic changes are therefore invisible between the expiry and the replay, which is a few seconds at most.
- **Signing in now reads the queue from IndexedDB** (`commandQueue.initialize()`) rather than checking the in-memory count. After a reload on the login page the count was 0, so a kept queue would never have resumed.

### Sign-out

- **Sign-out flushes, then asks.** `logout()` drains the queue first and throws `UnsentChangesError` if anything is left; `useSignOut` asks with `window.confirm` and calls `logout({ discardUnsent: true })` on yes. This is the first `window.confirm` in the app; a styled dialog would fit better, but the behaviour (ask before discarding) was the point.
- **A drain already running makes the count pessimistic.** `processQueue()` returns at once when another drain is in progress, so sign-out can count commands that are about to be confirmed. The worst case is an unnecessary question, never a silent loss.

### Retryable answers

- **409 means two things.** `ServiceError` conflicts are real rejections, but the idempotency wrapper also answers 409 for "same key, still being processed". The in-flight case now carries `Retry-After: 1`, and the client treats *any* answer with `Retry-After` as "not yet". Telling the two apart by message text would have broken the first time someone reworded it.
- **Rack::Attack counts in epoch-aligned windows.** A throttle with `period: 60` resets at every whole minute, so `Retry-After` is `period - epoch_time % period`, not the full period. The throttled responder runs outside Roda, which is why it builds its own headers.
- **A queued command's 429 must not toast.** The API client toasts every error unless told not to. A queued replay that the server asked to retry stays queued, so a "Rate limit exceeded" toast would contradict what happens next. Requests with an idempotency key (the queue's) and a `Retry-After` are now quiet.
- **Jitter is "full jitter" with a floor:** anywhere between a small minimum and the current backoff (commands: 1 s to the backoff; reconnects: 0.5 s to the backoff). A server's `Retry-After` gets up to 1 s added, so clients told the same reset time don't return at the same instant.

### Undoable deletes

- **An undoable delete is now a held command.** It is written to the queue at once with `notBefore` set to the end of the undo window. Drains skip it until then, and a timer drains again when the window closes. Undo removes the row with `cancelHeld`, which refuses once the window has passed, since a drain may have sent it by then. A reload within the window now keeps the delete, where before the object came back.
- **Held commands can be overtaken.** A later command for the same resource is sent while the held one waits. For deletes this doesn't arise, because the object and its children are already gone locally, but it would matter if anything else ever used `hold`. Phase D's one-mutation-at-a-time ordering removes the question.

### Test suite

- **A spy on a faked `setTimeout` outlives the fake.** A test in `commandQueue.spec.ts` spied on `setTimeout` while fake timers were installed and then switched back to real timers. Any later `vi.restoreAllMocks()` put the fake clock's `setTimeout` back on `globalThis`, so later tests hung on `await new Promise((r) => setTimeout(r, 0))`. The known-gap tests at the end of the file had hidden this: a timeout counts as the expected failure. Restore spies before the fake timers they wrapped.
- **Expected-failure markers can hide the wrong failure.** The previous point is an example. When a known-gap test is fixed, check that it now passes for the right reason, not only that the marker is gone.

### Coverage report

- **One passing test marks a whole guarantee as covered.** `SYNC-G-103` and `SYNC-G-106` each have several parts. Once their first tagged tests passed, the report showed them as covered, although the server half of `SYNC-G-106` (refusing another user's client) doesn't exist yet. Until the report can tell parts apart, an unmet part needs its own known-gap test to keep the guarantee open.

## Cursor and confirmation (workstream 2)

### Phase A: the change log

- **Deferred triggers never fire in specs.** DatabaseCleaner wraps each spec in a transaction that is rolled back, and deferred constraint triggers run at commit. Specs that check the log start with `SET CONSTRAINTS ALL IMMEDIATE`; every other spec pays nothing for the triggers.
- **A BEFORE INSERT trigger fills the new `workspace_id` columns,** from the parent row. No service had to change, and rows inserted by the previous release during a deploy get the column too. The backfill disables the tables' user triggers (`DISABLE TRIGGER USER`), or every row's `updated_at` would have moved and every client would have refetched everything; `expense_participants` has no `updated_at` trigger, so naming the trigger per table would have failed there.
- **A row without a scope fails the commit.** `sync_log_entry` raises rather than skipping, because a silently unlogged change is the failure mode the log exists to prevent. The coverage spec, which walks `ObjectRegistry`, is what keeps this from ever happening in production.
- **Membership and workspace rows fan out.** A membership is logged in its workspace's scope and in the member's own `user:` scope, together with the workspace row itself, so a new member's workspace list gets the workspace and a removed member's loses it. Workspace row changes are also logged in every member's scope, so a rename reaches members looking at another workspace. That makes a workspace rename cost one log entry per member: fine for households and small groups.
- **Deadlocks are possible across scopes.** A transaction that touches two scopes takes two counter locks, in the order its rows changed; two such transactions touching the same scopes in opposite orders can deadlock. Postgres aborts one, and the client retries it like any failed request. Memberships are the common case, since they always touch a workspace scope and a user scope. Watch `deadlock_detected` in the logs (`SYNC-G-1101`).
- **The differential test needed backdated rows.** Inside one spec transaction every row has the same `updated_at` (`now()` is the transaction start), so the timestamp catch-up can't tell old rows from new. The test disables the `updated_at` triggers to backdate the rows that exist "before" the cursor. `session_replication_role` would have been simpler but needs superuser rights the test user doesn't have.
- **`next` is a PL/pgSQL keyword** (`RETURN NEXT`), so it can't be a variable name.
- **Rotating epochs on restore is an action for the infra repo.** The restore runbook lives in the private infra repository: after restoring a backup it must run `UPDATE sync_scopes SET epoch = gen_random_uuid()`, or clients with cursors past the restore point skip changes.

### Phase B: poke and pull

- **Old and new paths run side by side, per connection.** The WebSocket records each connection's protocol version. Broadcasts and the new-member bootstrap skip protocol 3 connections, and the handshake doesn't send them timestamp syncs; they pull instead. Both paths stay until phase E.
- **Pulls on one connection are serialised** with a per-connection mutex. Without it a poke and a client pull computed at the same time could store an older cursor than the one last sent, and the next poke would send a message the client must reject and re-pull. The client's `from` check would recover, but noisily.
- **A poke that brings nothing sends nothing.** A poke for a change the viewer can't see, or already has, gives `to == from` and is dropped. A client pull is always answered, even when empty, so the client knows it is up to date.
- **The full-sync due time travels inside the cursor** (`full_due_at`, jittered over two hours when the full sync happens). The server compares it with its own clock, so the phone's clock no longer matters (bug #8), and partial pulls keep the same due time.
- **`syncedAt` stays, for display only.** The staleness indicator and the 7-day cache expiry read it. It now comes from the server's clock on every message and never feeds a sync decision.
- **The client checks `from` before applying.** A message that doesn't follow on from the cursor it holds is dropped and the scope is pulled again from that cursor; a `reset` replaces the scope. Lost pokes are covered by pulling after a quiet minute and when the tab becomes visible (at most once a minute).
- **A connection follows a scope from the moment its pull starts.** The first version only marked a scope as followed once the pull's answer had been sent. A change committed while that first pull was running was missing from the answer, and its poke found no follower, so the client stayed stale until its next quiet-minute pull. The Playwright run caught it as a flaky test. Following first means the poke waits on the pull lock and then sends the change.
- **A flaky test was a test race, not sync.** `cross-workspace-receipt` pressed Escape the instant the workspace menu appeared, before Headless UI had moved focus into it, so the menu sometimes stayed open and the next click closed it. It now presses Escape on the menu element. Finding that took a frame log, a Playwright trace and a Pinia state dump; the trace's action timings were what pointed at the test.
- **The personal scope cursor needs the user ID.** Pool scopes are `personal` and `workspace:<id>`; server scopes are `user:<id>` and `workspace:<id>`. The cursor is stored per pool scope together with its server scope, so it can be restored before the user ID is known.

### Phase C: mutation numbers and confirmation

- **Numbers are given on first send, not when queued.** The design numbers each command as it is queued. But an undoable delete is held for five seconds while later changes go out, and the server treats any number at or below the last one it processed as already done, so the held delete would have been dropped as a duplicate. `assignMutationId` numbers a command, in one IndexedDB transaction with the counter, right before its first send and stores the numbers on the row. Every resend reuses them, and numbers follow send order.
- **The client ID lives with the queue.** It is created with the first number and cleared with the queue (`commandDb.clearAll`), so a sign-out or a different user gets a new client, while an expired session, which keeps the queue, keeps its client too.
- **One command in flight, strictly in order.** A new change goes out directly only when nothing is queued, draining or in flight; otherwise it queues behind and the drain sends it. A drain requested while a direct request is in flight runs when it returns. Bursts of quick edits are slower on a high-latency connection; a batch endpoint is the remedy if that shows up.
- **Coalescing is gone already in phase C,** not phase D as planned. Merging commands can't work with mutation numbers: a merged command that includes one already sent either reuses its number (and the server drops the rest as a duplicate) or takes a new one (and the server applies the sent part twice, bug #1). Dropping it fixes bugs #1–#3 without waiting for intents.
- **Rows queued before the upgrade send both headers.** A command queued by protocol 2 may already have reached the server under its idempotency key. It now gets a mutation number and also its old `Idempotency-Key`; the server runs `Idempotency` inside the mutation-number check, so a resend is still recognised.
- **Rejections commit, like any decided answer.** The design rolls a rejection's savepoint back. The automated security review pointed out that this also removes the audit row `Auditable` writes for a denied call, so denials sent with sync headers went unaudited. Routes that answer 4xx write nothing else, so a rejection now commits; only a 5xx or a route that never answers rolls back, and those leave the number unused so a retry runs again.
- **Confirmation is the tagged change, as designed, after a detour.** A first version took the response as confirmation, since it carries the server's copy of what changed. That breaks `SYNC-G-407` ("never treated as confirmed on the strength of the response alone") and `SYNC-G-403`'s writes made after responding. Now:
  - the response names the scopes the mutation changed (`Sync-Mutation-Scopes`);
  - each sync message lists the requesting client's mutations whose entries fall in its range (`confirmedMutations`), counting every entry, not just each object's latest, so a change overwritten in the same range still confirms;
  - the queue keeps the overlay until a message for each followed scope includes the mutation, or a reset of that scope arrives.
  Scopes the client doesn't follow (another workspace) can't confirm anything and are ignored. After 10 seconds without confirmation the scope is pulled again; after another 10 the overlay ends with a console warning, so nothing stays pending for ever.
- **The server reads the mutation's scopes before commit** by running `SET CONSTRAINTS ALL IMMEDIATE` at the end of the request: the deferred triggers fire then, the counter locks are held for the short rest of the transaction, and the stored outcome records the scopes for resends. In specs this also fires the setup's pending triggers under the mutation's tag, so those specs fire them first.
- **Pulls name the client** (`clientId`), so the server can list that client's mutations. The queue tells the WebSocket store its client ID on start and when it first numbers a command; a change of ID sends fresh pulls, so the server knows it before the first mutation's changes arrive.
- **Pending overlays end only on confirmation.** `importObjects` no longer clears overlays by comparing the server's `updatedAt` with the phone's clock (bug #10). The queue clears a command's `update` refs when it is confirmed, and on start drops overlays no stored command links to. Two settlement flows created overlays without linking them to their command and relied on the import to clear them; they now pass their refs.

### Rest of workstream 2

- **Side effects were already transactional.** Notifications, emails and pushes are durable jobs inserted in the request's transaction, so they only happen if the mutation commits, and a resend gets the stored outcome without running the route (`SYNC-G-109`). The old warning in `Idempotency` about side effects firing before a rollback applies to code that calls external services inline, which no mutating route does today.
- **The issuer comes from the queue-owner marker.** `auth.ts` keeps `tayaway_last_user_id` for whoever's queue it is, including across an expired session, so commands record it as their issuer without the queue importing the auth store (which imports the queue). A command from another issuer is never sent.
- **One change the client can't apply no longer blocks a message.** Unknown object types and objects whose apply throws are skipped and recorded in `syncProblems`, the rest applies, and the cursor advances. This replaced an earlier rule (don't advance the cursor when applying throws) that would have re-pulled the same failing message for ever. The scope counts as possibly out of date until a reset of it applies cleanly; showing that to the user is transparency work (`SYNC-G-1005`).
- **The checksum is computed from what the client would receive.** The server hashes the objects of a full sync of the scope (the same serialiser, so per-viewer visibility matches), read in the pull's snapshot, and only when the pull asks (`verify`). The client hashes its server copies of the scope, without unconfirmed creates, and skips the comparison while any local work is unconfirmed. A Playwright test checks the two agree on real data, and was confirmed to fail when they don't.

## Mutation model (workstream 3)

- **Replay is per pending change, not a second copy of the pool.** The design keeps two layers, server state and local state recomputed from pending intents. The pool already keeps server copies separately from pending overlays and merges them on every read, so replay fits there: a pending change may carry an intent, and the read recomputes its effect from the intent against the current server copy (and the pending changes before it). A change whose intent this build doesn't know falls back to the changes recorded when it was made.
- **Most pending changes already replay correctly.** Field updates carry absolute values (`completed: true`, not "toggle"), which recompute to themselves. The only overlays built from a snapshot were the poll's date-range list, which hid ranges others added while a change was pending; those are now the first two intents.
- **The REST request stays stored with the command.** The design derives the request from the intent at send time. Commands keep the method, path and body recorded when queued, with the intent name, arguments and base values beside them on the rollback linkage. The server keeps old request shapes working for the compatibility window anyway (doc/protocol-versioning.md), so deriving requests would add a second place to keep compatible without a benefit yet.
- **Base values are plain JSON copies.** Values read from the pool are Vue proxies, which IndexedDB can't store; the intent's arguments and base values are copied through JSON.

## Rejections and the transparency API (workstream 4)

- **The transparency API is one derived store.** `syncStatus` keeps no state of its own beyond the connection hold and the per-device "last viewed" record; everything else is derived from the command queue (states, pending list, rejections, progress, confirmations awaited) and the WebSocket (connection, round trips, last contact, problems, attribution). Screens ask it; none of them reach into the queue.
- **"Degraded" has two measured sources:** a slow pong (over 3 s) and a working socket whose requests keep failing (a retry is armed). The pong watchdog already treats a missing pong as a dead connection and reconnects, so "stalled" shows as offline.
- **Rejections live with the queue.** They are a third IndexedDB store beside the commands and the client meta, cleared with them at sign-out, and keep the request so the user can retry it (as a new mutation, after every existing one) or dismiss it. The pill stays up while any are unacknowledged, which changed one Playwright test from "the pill disappears" to "the report stays until dismissed".
- **"Everything saved" excludes unacknowledged rejections.** A rejected change isn't pending, but telling the user everything is saved while one of their changes failed would be the surprise this project exists to prevent.
- **Attribution comes from the log's client tags.** A catch-up maps each change's client to its user through `sync_clients`. Changes made without a client (jobs, the admin site, migrations) and resets carry no attribution; the spec allows bulk changes to be summarised.
- **Online-only actions are declared, but only one screen uses the declaration so far.** Session management disables its buttons with a visible reason while offline. Passkeys, email change, push and notification settings still find out by failing.

## Local storage, users and tabs (workstream 5)

- **Mutation numbers made two tabs a data-loss risk.** Both tabs draw numbers from the same IndexedDB counter. If both send, a higher number can reach the server first, and the lower one is then answered as a duplicate and never applied. A Playwright test with two tabs adding items lost some of them two runs in three with every tab sending, and none with one sender.
- **One sender per browser profile (OQ-7).** The tab holding the `tayaway-command-queue` Web Lock sends; the lock passes to another tab when it closes. Other tabs write to the shared queue and post `enqueued` on a BroadcastChannel. The sender posts each command's outcome with its rollback linkage, so the tab that made the change confirms or rolls back its own overlays, and `changed` after each flush so the others refresh their counts and rejections. Where Web Locks are missing every tab sends, which is safe only with one tab open.
- **Deleted storage is detected with a marker in two places.** The same random marker lives in localStorage and in the queue's IndexedDB meta store. If localStorage still has it but IndexedDB doesn't, the database was deleted under the app, and the user is told unsent changes may be lost; the empty database then syncs from scratch. The other direction is normal: an expired session clears localStorage but keeps the queue. If the platform deletes both, it looks like a fresh install, which the spec accepts it can't tell apart.
- **"At risk" is a heuristic.** Browsers don't say "private browsing". A failed write, or a quota under 120 MB (what private modes give), marks offline changes as at risk; the panel then asks the user to stay online until changes are saved.

## Reset and versioning (workstream 6, part)

- **Repair clears server data, not pending overlays.** `poolDb.clearAll` also wipes the persisted overlays, which would have hidden queued changes after a reload. Repair uses a narrower `clearServerData`, forgets the cursors, and pulls every followed scope from scratch; the replacements keep overlays and unconfirmed creates, which a probe test confirms.
- **The server resets clients by rotating epochs.** `Sync::ForceReset` is the same mechanism the backup-restore step uses, scoped to everyone, one workspace, or one user (their own scope and their workspaces, which also resets their co-members: harmless, only slower). Selecting by client version isn't offered; the protocol version gate already handles old clients.

## Visibility (workstream 6, part)

- **Visibility is per workspace, which keeps it simple.** Every member sees all of a workspace's objects; roles only change what they may do. So "visibility changes" are membership changes, and the log already carries those in both scopes. What was missing was the client side: a workspace leaving the personal scope (or a refused pull) now clears that workspace from memory and IndexedDB and says so, "You left …" when the change was the user's own (from the attribution), "You no longer have access to …" otherwise.
- **Permissions are recomputed by reloading.** Permissions ride on every object and depend on the viewer's role, so a change to the user's own membership reloads that workspace. Policy code is covered by a digest of `app/policies` in the cursor: any deploy that changes a policy resets every client on its next pull, without anyone remembering to bump a cache version.
- **One command in flight exposed a test race.** A guests test read the server immediately after the UI updated optimistically; with commands now sent strictly one at a time, the second request could still be in flight. It now polls for the server state.

## Initial sync (workstream 6, part)

- **Only a first load is split.** A client pulling a scope with no cursor and nothing in its pool asks for a first load (`firstLoad`); the server then sends the full answer in two messages from one snapshot: the core (workspace, members, events, notifications) without a cursor, then the rest with it. A periodic reset of a scope the client already holds stays one message, because a split would make lists briefly vanish and reappear.
- **Completeness has three sources:** a first load's `completeTypes`, a scope that has arrived whole (from the server, or restored from the cache with its cursor), and nothing else. Before anything arrives nothing is complete, so a screen can say "loading" instead of "no events yet". Only the Events and Tasks screens use it so far.
- **A first load confirms mutations only when complete.** The first part is a reset of the core only, so it would otherwise have counted as including every pending mutation.

## Concurrency (workstream 6, part)

- **The event update endpoint replaced fields the request didn't mention.** It always set the name and description, treating a missing one as empty. That stayed hidden because the client always sent every field, which is exactly what undid concurrent edits to other fields (`SYNC-G-502`). Making the client send only changed fields broke three Playwright tests and cleared descriptions, until the endpoint treated a missing field as "leave it" (and an explicit null as "clear"). Older clients, which send every field, are unaffected.
- **Merge rules are declarations, not code.** The server applies writes in order, field by field, so last-writer-wins needs no merging code; declaring the rule per type (with deletion-wins and field groups) makes the behaviour explicit and lets a spec check every type has one.
- **Overwrites are detected on the server, from the base values the client already records.** An update sends the fields it changes as its user saw them (`Sync-Base`). If one of them had changed since, and the update replaces it, the previous value belonged to someone who didn't see this change; the latest log entry's client names them, and they get an in-app notification with their value (`OQ-10`). Restoring it is a normal edit for now. In specs the change-log triggers fire immediately, so "the latest entry" had to exclude the current client's own.

## Operations (workstream 7)

- **No metrics system, so logs and a table.** The app has no metrics pipeline; the admin site reads tables. Server timings go to structured `[SyncMetrics]` log lines (mutations with lock wait, pulls with size and trigger), client reports to `sync_client_reports`, and the admin dashboard summarises the last day. Alerts and graphs need a log pipeline that doesn't exist yet.
- **Reports are safe by construction.** The server keeps only known kinds and allow-listed detail keys whose values are integers or short codes; a rejection's reason, which can quote user content, never leaves the client. Batches are capped, rate-limited and pruned after 30 days.
- **The admin site's read-only database user needs grants.** In production the admin site uses its own read-only connection; `sync_clients` and `sync_client_reports` are new tables, so the infra repository's grants must include them, or the dashboard's sync panel fails.
- **The automated security review caught a cross-workspace read.** Overwrite detection took the object named in a client header at its word; it now requires the object to be in one of the requester's workspaces and the notified author to still be a member.
