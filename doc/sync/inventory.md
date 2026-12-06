# Sync Engine v2: gap inventory

The code-read half of the gap inventory ([roadmap.md](roadmap.md#gap-inventory)). `mise run sync:coverage` merges it with the test results: a tagged test always decides an ID's status, and this table speaks only for IDs no test has settled. It also gives every ID a workstream, so the report can count open gaps per workstream.

Read 2026-11-28 against the code at the time. Statuses:

- **Not met:** the code shows the guarantee doesn't hold. It gets a known-gap test when its workstream starts.
- **Believed met:** the code suggests it holds, but no test proves it. Gets a probe test.
- **Unknown:** can't tell from reading; needs a probe test.

Scenarios are *Not met* while any guarantee they rely on is open.

| ID | Status | Workstream | Evidence |
|---|---|---|---|
| SYNC-G-101 | Believed met | Mutation model | Commands are stored before they are shown as applied, undoable deletes included; intents are named and never change meaning, and rows from older builds replay with their old idempotency key |
| SYNC-G-102 | Believed met | Mutation model | Mutation numbers recognise every resend; commands are never merged (bugs #1–#4, #6 fixed) |
| SYNC-G-103 | Believed met | Queue and durability | Session expiry keeps the queue; a different user signing in reports what it discards; sign-out asks first (bug #11 fixed) |
| SYNC-G-104 | Believed met | Queue and durability | 429 and hinted 409 are retryable and `Retry-After` is honoured (bug #5 fixed); a flush resumes at the first unsent command |
| SYNC-G-105 | Believed met | Local storage and users | Persistent storage is requested at start; a failed write or a private-browsing quota marks offline changes at risk in the panel; a marker kept in both localStorage and IndexedDB detects deleted storage and tells the user |
| SYNC-G-106 | Believed met | Cursor and confirmation | Sign-out sends the queue first and asks before discarding the rest; the server refuses a client that belongs to another user and forgets a client at sign-out |
| SYNC-G-107 | Believed met | Mutation model | Same numbers on every resend, no merging or cancelling |
| SYNC-G-108 | Believed met | Queue and durability | Session expiry keeps the queue and the owner marker; the login page says the changes are kept; signing in again resumes them (bug #11 fixed) |
| SYNC-G-109 | Believed met | Cursor and confirmation | Notifications and emails are queued as jobs in the mutation's transaction, and a resend gets the stored outcome |
| SYNC-G-110 | Believed met | Transparency API | A command is marked stuck after 5 temporary failures or 2 minutes, stays queued, and the pill and panel say so |
| SYNC-G-111 | Believed met | Cursor and confirmation | The server recognises every resend by mutation number; confirmed commands leave IndexedDB |
| SYNC-G-112 | Believed met | Queue and durability | The queue sends one request per coalesced command, so request size doesn't grow with the backlog |
| SYNC-G-113 | Believed met | Cursor and confirmation | Commands record their issuer and protocol version when queued, and their client and mutation IDs on first send (so a held command is numbered when released) |
| SYNC-G-114 | Unknown | Mutation model | Added 2026-12-06 after a review found an 8 KB `Sync-Base` header could block a long description's edits (fixed: long base values go as digests). Body sizes, other headers and the size of server messages and first loads are unchecked |
| SYNC-G-115 | Unknown | Local storage and users | Added 2026-12-06 after a review found cursors and acknowledged mutation numbers surviving sign-out (fixed: teardown resets the WebSocket store, a queue reset forgets outcomes and held commands). Other stores' in-memory state is unchecked |
| SYNC-G-201 | Believed met | Initial sync | Pages render from the pool hydrated from IndexedDB |
| SYNC-G-202 | Believed met | Mutation model | `useMutation` applies to the pool before the request |
| SYNC-G-203 | Believed met | Mutation model | Creates use `crypto.randomUUID()` and servers accept client IDs |
| SYNC-G-204 | Believed met | Initial sync | A first load sends the core (workspace, members, events, notifications) and the children of a deep-linked event first, then the rest with the cursor, from one snapshot |
| SYNC-G-205 | Believed met | Initial sync | `useCollectionReady`; the Events and Tasks screens show "loading" until their collection arrives. Other screens still show empty states early |
| SYNC-G-206 | Believed met | Initial sync | Completeness per scope and per collection (`isComplete`), from the first load's `completeTypes`, the cursor or the cache |
| SYNC-G-301 | Believed met | Cursor and confirmation | Every message is a consistent snapshot chained by cursor, catch-up equals reset (differential test), and a checksum check repairs drift |
| SYNC-G-302 | Believed met | Cursor and confirmation | Protocol 3 reads a log numbered at commit; the timestamp path older clients use keeps bug #9 until phase E |
| SYNC-G-303 | Believed met | Mutation model | Bug #2 fixed; deletion entries are kept 30 days, older cursors reset |
| SYNC-G-304 | Believed met | Cursor and confirmation | Protocol 3 serves live updates and catch-up with the same pull |
| SYNC-G-305 | Believed met | Local storage and users | Pool, cursors and pending overlays persist to IndexedDB, flushed when the page is hidden |
| SYNC-G-306 | Believed met | Initial sync | Each message is one consistent snapshot, so a child never arrives without its parent; a first load sends events before their children |
| SYNC-G-307 | Believed met | Cursor and confirmation | Each message is read in one REPEATABLE READ snapshot; a large catch-up is not paged |
| SYNC-G-308 | Believed met | Cursor and confirmation | Messages chain by from/to and the client drops one that does not follow on |
| SYNC-G-309 | Believed met | Cursor and confirmation | Unknown, foreign, other-epoch, ahead and behind-horizon cursors get a reset |
| SYNC-G-310 | Believed met | Cursor and confirmation | Triggers log every writer, including cascades; no end-to-end test yet |
| SYNC-G-311 | Believed met | Cursor and confirmation | Rows, log and head are read in one snapshot |
| SYNC-G-312 | Believed met | Cursor and confirmation | A message that does not follow on triggers a pull; quiet and visibility pulls cover lost pokes |
| SYNC-G-313 | Believed met | Cursor and confirmation | Every six hours the client asks for a checksum of its workspace and resets it on a mismatch; the server decides the periodic full sync. The personal scope is not checked |
| SYNC-G-314 | Believed met | Cursor and confirmation | Broadcasts don't wait on the client's queue; the `OQ-6` bound is unmeasured |
| SYNC-G-315 | Believed met | Cursor and confirmation | A differential test shows full state plus a catch-up equals a fresh full sync |
| SYNC-G-316 | Believed met | Cursor and confirmation | Cursor persisted with the object flush and not advanced on apply failure |
| SYNC-G-317 | Believed met | Cursor and confirmation | Unknown types and failing objects are skipped and recorded; the rest applies and the scope counts as possibly out of date until a clean reset. Not yet shown to the user or reported to the server (`SYNC-G-1005`, `SYNC-G-1102`) |
| SYNC-G-318 | Believed met | Cursor and confirmation | The client stores and returns the cursor unchanged |
| SYNC-G-319 | Unknown | Cursor and confirmation | Added 2026-12-06 after a review found a profile edit reloading the workspace and an accepted invite forcing a reset (both fixed). Resets are counted (`SYNC-G-1101`) but not required to be rare |
| SYNC-G-320 | Unknown | Cursor and confirmation | Added 2026-12-06 after a review found two overlapping first loads wiping a scope and a flush persisting a cursor that moved during its writes (both fixed). Nothing tests overlap in general; deterministic simulation would |
| SYNC-G-401 | Believed met | Cursor and confirmation | One command in flight, in order, numbered on first send |
| SYNC-G-402 | Believed met | Cursor and confirmation | Imports never clear pending changes; only confirmation does |
| SYNC-G-403 | Believed met | Cursor and confirmation | Pending ends when a sync message for each followed scope includes the mutation, or on rejection |
| SYNC-G-404 | Believed met | Mutation model | Pending changes with an intent are recomputed against the latest server state on every read; plain field updates carry absolute values, which recompute to themselves |
| SYNC-G-405 | Believed met | Mutation model | Intent `apply` functions are pure; IDs come from their arguments |
| SYNC-G-406 | Believed met | Mutation model | The only server-assigned values screens show for objects the user can create are task items' added and completed times, which say "not saved yet" until confirmed; other optimistic creates show only values the user chose |
| SYNC-G-407 | Believed met | Cursor and confirmation | A late confirmation pulls the scope again; a second wait ends the pending state with a warning |
| SYNC-G-408 | Believed met | Mutation model | Updates record an intent name, arguments and the touched fields as the user saw them, stored with the command |
| SYNC-G-501 | Believed met | Concurrency | Every registry entry declares its merge rules by name (`MergeRules`): last writer wins per field, deletion wins, and field groups; a spec checks them all |
| SYNC-G-502 | Believed met | Concurrency | Event edits send only changed fields and the server leaves the rest; other forms send what their callers set |
| SYNC-G-503 | Believed met | Concurrency | Collection members are separate objects with client IDs |
| SYNC-G-504 | Believed met | Concurrency | Updates send base values, long ones as digests; the server notices a replaced value changed since its user saw it and notifies whoever set that value in an update with a base (`sync_field_authors`) with their value. Values set any other way notify nobody. Restoring is a manual edit |
| SYNC-G-505 | Believed met | Concurrency | Services validate against the database inside the request |
| SYNC-G-506 | Believed met | Concurrency | Cross-object rules are unique indexes (one attendance per person per event, one vote per range, one poll per event, one settlement chain), except the host and guest checks, which now run under the event's row lock. Clearing dates against a concurrent poll resolution is not checked |
| SYNC-G-507 | Believed met | Concurrency | Moving a task item is one PUT that sets position and list together |
| SYNC-G-508 | Believed met | Concurrency | A command can be queued as contested; the sync status API and panel show it as not certain until confirmed. No feature enforces a limit yet, so none uses it |
| SYNC-G-509 | Not met | Concurrency | New items are appended in server arrival order, so two clients' runs can interleave; keeping runs contiguous needs a sequence CRDT, which `OQ-5` defers until a feature needs ordered insertion |
| SYNC-G-510 | Believed met | Concurrency | Rules come from a named set; an unknown name fails at boot |
| SYNC-G-601 | Believed met | Rejections | Rejections roll back at once, are stored with reason and request until dismissed, survive reloads, and can be retried; covered end to end by the offline-queue Playwright test |
| SYNC-G-602 | Believed met | Rejections | Skip and continue (`OQ-4`): dependants are rejected on their own by the server and grouped in one report |
| SYNC-G-603 | Believed met | Rejections | A rejected command is removed and the drain continues |
| SYNC-G-604 | Believed met | Rejections | A rejected change whose fields someone changed since its user saw them names that person ("… changed it first") |
| SYNC-G-701 | Believed met | Visibility | Visibility is per workspace. When the personal scope deletes a workspace, or a pull for it is refused, its data leaves memory and storage, its cursor goes, and the user is told; the app moves off it if it was current |
| SYNC-G-702 | Believed met | Visibility | A change to the user's own membership reloads that workspace; the cursor carries a digest of the policy code, so a deploy that changes a policy resets every client |
| SYNC-G-703 | Believed met | Visibility | A 403 replay is a permanent failure, rolled back and reported |
| SYNC-G-704 | Believed met | Visibility | New members get a full workspace sync on join and on connect |
| SYNC-G-705 | Believed met | Visibility | Visibility changes only with membership, which the log carries in the workspace and the member's own scope, with the workspace row itself |
| SYNC-G-706 | Believed met | Transparency API | Online-only actions are declared in `useOnlineOnly`; session management uses it. Other online-only screens still fail after the fact |
| SYNC-G-707 | Unknown | Visibility | Added 2026-12-06 after a review found accepted invites in the change log but not in the checksum snapshot (fixed: models declare `synced?`, catch-up sends the rest as deletions). The differential test builds a hand-picked history, so other types' rules are unchecked |
| SYNC-G-801 | Believed met | Reset and versioning | A reset replaces server state only; pending overlays and unconfirmed creates stay and the queue replays on top (probe test) |
| SYNC-G-802 | Believed met | Reset and versioning | Protocol version gate with the update-required flow; commands kept |
| SYNC-G-803 | Believed met | Cursor and confirmation | Mutation numbers never expire while the client is signed in (bug #6 fixed) |
| SYNC-G-804 | Believed met | Reset and versioning | "Reload from the server" in the sync status panel discards local server data and cursors and rebuilds them, keeping the queue, and says so first |
| SYNC-G-805 | Believed met | Reset and versioning | `Sync::ForceReset` rotates the epochs of every scope, one workspace or one user, and pokes them; run from the console. No selection by client version |
| SYNC-G-806 | Believed met | Operations | `syncStatus.diagnostics()`: versions, connection, cursors, queue, rejections and problems, without change content; copied from the panel. Not yet loadable into a test harness |
| SYNC-G-807 | Believed met | Reset and versioning | Rows from protocol 2 replay with their idempotency key; unknown intents fall back to their recorded changes |
| SYNC-G-808 | Believed met | Reset and versioning | Commands are sent unchanged whether or not a reset happened, so outcomes are the same |
| SYNC-G-901 | Believed met | Multiple tabs | One tab, elected with a Web Lock, sends every command; the others queue, notify it over a BroadcastChannel and apply the outcomes it reports. Without Web Locks every tab sends |
| SYNC-G-902 | Believed met | Multiple tabs | Other devices are separate connections with no special handling |
| SYNC-G-1001 | Believed met | Transparency API | `syncStatus.objectState`: pending, failed, and changed by someone else since last viewed on this device |
| SYNC-G-1002 | Believed met | Transparency API | Offline, degraded (slow pongs or failing requests) or connected, from measurements; last contact known; retry now |
| SYNC-G-1003 | Believed met | Transparency API | Pending changes and rejections are listed in words in the sync status panel; both persist across reloads |
| SYNC-G-1004 | Believed met | Transparency API | Catch-ups name the user behind each change made by a client; resets are not attributed |
| SYNC-G-1005 | Believed met | Transparency API | `possiblyOutOfDate`, separate from pending changes; per scope only as far as `syncProblems` and `hasSynced` go |
| SYNC-G-1006 | Believed met | Transparency API | Pong timeout forces a reconnect; fetches time out |
| SYNC-G-1007 | Believed met | Transparency API | Flushes report progress; a catch-up is one message, so it has no progress of its own |
| SYNC-G-1008 | Believed met | Transparency API | `mutationState`: queued, sent, confirmed or rejected, confirmed meaning server state including it arrived |
| SYNC-G-1009 | Believed met | Transparency API | `everythingSaved` and `waitUntilSaved()`; the panel says when all changes are saved |
| SYNC-G-1010 | Believed met | Transparency API | Worse shows at once; back to connected after a 10 s hold, doubling per flap within 5 minutes, up to 60 s |
| SYNC-G-1011 | Believed met | Transparency API | Progress is measured against the commands there were when the flush started |
| SYNC-G-1012 | Believed met | Cursor and confirmation | Sync runs over the WebSocket; the service worker has only a precache, no runtime caching |
| SYNC-G-1101 | Believed met | Operations | `[SyncMetrics]` log lines time every mutation (lock wait included) and pull, with sizes and outcomes; clients report flush timings. No dashboards or alerts on them yet |
| SYNC-G-1102 | Believed met | Operations | Clients report rejections, apply failures, divergence, stuck commands, lost storage and flush timings, queued in localStorage and sent in batches each minute; rate-limited |
| SYNC-G-1103 | Believed met | Operations | The admin dashboard shows sync clients, report counts for the last day, and the clients reporting most |
| SYNC-G-1104 | Believed met | Operations | Request logs carry `client:mutation`; log entries carry the mutation tag; sync messages list confirmed mutations |
| SYNC-G-1105 | Believed met | Operations | "Copy diagnostics" in the sync status panel |
| SYNC-G-1106 | Believed met | Operations | Admin sees clients and their recent reports; sessions record versions. No per-user drill-down yet |
| SYNC-G-1107 | Believed met | Operations | Reports keep only allow-listed codes and numbers; request logs hold method, path, status and duration with query values redacted |
| SYNC-G-1108 | Believed met | Queue and durability | Full jitter on command retries and reconnects (bug #7 fixed); periodic full syncs were already jittered |
| SYNC-S-001 | Believed met | Transparency API | Relies on `SYNC-G-1001` and `SYNC-G-101` |
| SYNC-S-002 | Believed met | Concurrency | Relies on `SYNC-G-501`, `SYNC-G-502`, `SYNC-G-504`, `SYNC-G-1004` |
| SYNC-S-003 | Believed met | Mutation model | Relies on `SYNC-G-102`, `SYNC-G-303`, `SYNC-G-401` |
| SYNC-S-004 | Believed met | Concurrency | Deletion wins: an edit to a deleted object is rejected by the server and reported with its reason |
| SYNC-S-005 | Believed met | Visibility | Relies on `SYNC-G-701`, `SYNC-G-703` |
| SYNC-S-006 | Believed met | Cursor and confirmation | Relies on `SYNC-G-102`, `SYNC-G-403` |
| SYNC-S-007 | Believed met | Cursor and confirmation | Relies on `SYNC-G-309`, `SYNC-G-803`, `SYNC-G-1005` |
| SYNC-S-008 | Believed met | Reset and versioning | Relies on `SYNC-G-101`, `SYNC-G-807` |
| SYNC-S-009 | Believed met | Rejections | Relies on `SYNC-G-601`, `SYNC-G-1003` |
| SYNC-S-010 | Believed met | Multiple tabs | Relies on `SYNC-G-901`; a Playwright test edits from two tabs at once |
| SYNC-S-011 | Believed met | Cursor and confirmation | Relies on `SYNC-G-318`, `SYNC-G-403` |
| SYNC-S-012 | Believed met | Cursor and confirmation | Relies on `SYNC-G-302`, `SYNC-G-311` |
| SYNC-S-013 | Believed met | Mutation model | Relies on `SYNC-G-101`, `SYNC-G-102` |
| SYNC-S-014 | Not met | Concurrency | No feature has a limited spot to contest yet; when one does, its claim is queued as contested (`SYNC-G-508`) and its rejection names who got there first (`SYNC-G-604`) |
| SYNC-S-015 | Believed met | Transparency API | Relies on `SYNC-G-104`, `SYNC-G-1002`, `SYNC-G-1007`, `SYNC-G-1010` |
| SYNC-S-016 | Believed met | Initial sync | A first load from a link to an event sends that event and its children with the core; lists say when they are still loading |
| SYNC-S-017 | Believed met | Initial sync | Relies on `SYNC-G-205`, `SYNC-G-306`, `SYNC-G-307`, `SYNC-G-1009` |
| SYNC-S-018 | Believed met | Reset and versioning | Relies on `SYNC-G-804`, `SYNC-G-806` |
| SYNC-S-019 | Believed met | Visibility | Relies on `SYNC-G-704`, `SYNC-G-705`, `SYNC-G-302`, `SYNC-G-205` |
| SYNC-S-020 | Believed met | Mutation model | Relies on `SYNC-G-102`, `SYNC-G-107`, `SYNC-G-303`; covered by the lost-response Playwright tests |
| SYNC-S-021 | Believed met | Local storage and users | Relies on `SYNC-G-106`, `SYNC-G-103` |
| SYNC-S-022 | Believed met | Queue and durability | Relies on `SYNC-G-108`, `SYNC-G-101`; needs a Playwright scenario |
| SYNC-S-023 | Believed met | Local storage and users | Relies on `SYNC-G-105` |
| SYNC-S-024 | Believed met | Cursor and confirmation | Relies on `SYNC-G-309` |
| SYNC-S-025 | Believed met | Cursor and confirmation | Relies on `SYNC-G-308`, `SYNC-G-302` |
| SYNC-S-026 | Believed met | Rejections | Relies on `SYNC-G-601`, `SYNC-G-1003` |
| SYNC-S-027 | Believed met | Transparency API | Relies on `SYNC-G-1009`, `SYNC-G-206`, `SYNC-G-1003` |
| SYNC-S-028 | Believed met | Visibility | Leaving a workspace says "You left …", from the change's attribution |
