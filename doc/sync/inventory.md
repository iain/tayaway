# Sync Engine v2: gap inventory

The code-read half of the gap inventory ([roadmap.md](roadmap.md#gap-inventory)). `mise run sync:coverage` merges it with the test results: a tagged test always decides an ID's status, and this table speaks only for IDs no test has settled. It also gives every ID a workstream, so the report can count open gaps per workstream.

Read 2026-11-28 against the code at the time. Statuses:

- **Not met:** the code shows the guarantee doesn't hold. It gets a known-gap test when its workstream starts.
- **Believed met:** the code suggests it holds, but no test proves it. Gets a probe test.
- **Unknown:** can't tell from reading; needs a probe test.

Scenarios are *Not met* while any guarantee they rely on is open.

**Meets** lists the points of [What counts as covered](spec.md#what-counts-as-covered) a reviewer judged met, or `none`; point 2 also needs a passing property test, which the report checks. A guarantee's point 4 comes from mutation testing, so its Meets never lists 4; a scenario's still does, granted where its test began as an expected failure or was seen failing against a deliberate break. A scenario's point 3 comes from its end-to-end test passing in the `impaired` Playwright project too, so its Meets never lists 3. Rated 2026-12-06 from each ID's spec text, the names of its tagged tests and the test history; point 5 where the guarantee lives on one side or a tagged end-to-end test exists. IDs without tests are `none`.

| ID | Status | Workstream | Meets | Evidence |
|---|---|---|---|---|
| SYNC-G-101 | Believed met | Mutation model | 5 | Commands are stored before they are shown as applied, undoable deletes included; intents are named and never change meaning, and rows from older builds replay with their old idempotency key. The simulation's histories of task-list edits, drops, broken sockets and crashes lose no accepted edit (a queued delete restored by the write-behind cache fixed 2026-12-06). Edits now show only once their command is stored, undoable deletes, date ranges and net settlements included: before, closing the app straight after an edit could lose it (found by `SYNC-S-001`, fixed 2026-12-06). Crashes strike before any IndexedDB transaction, starting up included, which catches an edit shown before it was stored; app updates are unchecked |
| SYNC-G-102 | Believed met | Mutation model | 1, 5 | Mutation numbers recognise every resend; commands are never merged (bugs #1–#4, #6 fixed). A committed property over generated command histories (task lists and expenses, through the real routes) resends any earlier mutation, also after the retention window and after others' writes, and crashes the server after the work, by raising or by answering 500: a resend always gets the first answer and changes nothing, and a crash leaves nothing behind (seen failing with resends treated as new and with the 500 rollback removed) |
| SYNC-G-103 | Believed met | Queue and durability | 5 | Session expiry keeps the queue; a different user signing in reports what it discards; sign-out asks first (bug #11 fixed) |
| SYNC-G-104 | Believed met | Queue and durability | 1, 5 | 429 and hinted 409 are retryable and `Retry-After` is honoured (bug #5 fixed); a flush resumes at the first unsent command |
| SYNC-G-105 | Believed met | Local storage and users | 1, 5 | Persistent storage is requested at start; a failed write or a private-browsing quota marks offline changes at risk in the panel; a marker kept in both localStorage and IndexedDB detects deleted storage and tells the user |
| SYNC-G-106 | Believed met | Cursor and confirmation | none | Sign-out sends the queue first and asks before discarding the rest; the server refuses a client that belongs to another user and forgets a client at sign-out |
| SYNC-G-107 | Believed met | Mutation model | 5 | Same numbers on every resend, no merging or cancelling |
| SYNC-G-108 | Believed met | Queue and durability | 1 | Session expiry keeps the queue and the owner marker; the login page says the changes are kept; signing in again resumes them (bug #11 fixed) |
| SYNC-G-109 | Believed met | Cursor and confirmation | 5 | Notifications and emails are queued as jobs in the mutation's transaction, and a resend gets the stored outcome. The mutation-number property counts the notifications an expense sends: resends and crashes add none |
| SYNC-G-110 | Believed met | Transparency API | 1, 5 | A command is marked stuck after 5 temporary failures or 2 minutes, stays queued, and the pill and panel say so |
| SYNC-G-111 | Believed met | Cursor and confirmation | none | The server recognises every resend by mutation number; confirmed commands leave IndexedDB |
| SYNC-G-112 | Believed met | Queue and durability | none | The queue sends one request per coalesced command, so request size doesn't grow with the backlog |
| SYNC-G-113 | Believed met | Cursor and confirmation | 5 | Commands record their issuer and protocol version when queued, and their client and mutation IDs on first send (so a held command is numbered when released) |
| SYNC-G-114 | Unknown | Mutation model | 5 | Added 2026-12-06 after a review found an 8 KB `Sync-Base` header could block a long description's edits (fixed: long base values go as digests). The simulation's task-list names at the limit and around the digest cut-off, in characters up to four bytes long, are never refused. Types with more fields, other headers and the size of server messages and first loads are unchecked |
| SYNC-G-115 | Unknown | Local storage and users | none | Added 2026-12-06 after a review found cursors and acknowledged mutation numbers surviving sign-out (fixed: teardown resets the WebSocket store, a queue reset forgets outcomes and held commands). Other stores' in-memory state is unchecked |
| SYNC-G-201 | Believed met | Initial sync | 5 | Pages render from the pool hydrated from IndexedDB |
| SYNC-G-202 | Believed met | Mutation model | 5 | `useMutation` applies to the pool before the request |
| SYNC-G-203 | Believed met | Mutation model | none | Creates use `crypto.randomUUID()` and servers accept client IDs |
| SYNC-G-204 | Believed met | Initial sync | none | A first load sends the core (workspace, members, events, notifications) and the children of a deep-linked event first, then the rest with the cursor, from one snapshot |
| SYNC-G-205 | Believed met | Initial sync | 1, 5 | `useCollectionReady`; the Events and Tasks screens show "loading" until their collection arrives. Other screens still show empty states early |
| SYNC-G-206 | Believed met | Initial sync | 5 | Completeness per scope and per collection (`isComplete`), from the first load's `completeTypes`, the cursor or the cache |
| SYNC-G-301 | Believed met | Cursor and confirmation | none | Every message is a consistent snapshot chained by cursor, catch-up equals reset (differential test), and a checksum check repairs drift |
| SYNC-G-302 | Believed met | Cursor and confirmation | none | Protocol 3 reads a log numbered at commit; the timestamp path older clients use keeps bug #9 until phase E |
| SYNC-G-303 | Believed met | Mutation model | 5 | Bug #2 fixed; deletion entries are kept 30 days, older cursors reset |
| SYNC-G-304 | Believed met | Cursor and confirmation | none | Protocol 3 serves live updates and catch-up with the same pull |
| SYNC-G-305 | Believed met | Local storage and users | none | Pool, cursors and pending overlays persist to IndexedDB, flushed when the page is hidden |
| SYNC-G-306 | Believed met | Initial sync | none | Each message is one consistent snapshot, so a child never arrives without its parent; a first load sends events before their children |
| SYNC-G-307 | Believed met | Cursor and confirmation | none | Each message is read in one REPEATABLE READ snapshot; a large catch-up is not paged |
| SYNC-G-308 | Believed met | Cursor and confirmation | none | Messages chain by from/to and the client drops one that does not follow on; the pool keeps an object only if its server `updatedAt` is newer, which alone also holds this (findings.md, late findings). A simulation over another device's writes, with live updates delivered, delivered again late, lost with their socket, overlapping pulls and crashes, checks after every step that no list goes back a version, disappears before its deletion or comes back |
| SYNC-G-309 | Believed met | Cursor and confirmation | 1, 5 | Unknown, foreign, other-epoch, ahead and behind-horizon cursors get a reset. A property over generated histories with compaction, epoch rotation and full syncs falling due checks that every cursor which must reset does, that none resets with nothing in the way, and that an answer which isn't a reset always catches up to what a reset loads (seen failing with the epoch and horizon checks removed) |
| SYNC-G-310 | Believed met | Cursor and confirmation | none | Triggers log every writer, including cascades, and touch objects whose derived fields a changed row feeds (migration 062); `users` has no trigger, so its writers (`Users::UpdateProfile`, `Users::VerifyEmailChange`) touch the memberships by hand and a new writer would go unlogged; no end-to-end test yet |
| SYNC-G-311 | Believed met | Cursor and confirmation | none | Rows, log and head are read in one snapshot |
| SYNC-G-312 | Believed met | Cursor and confirmation | 1 | A message that does not follow on triggers a pull; quiet and visibility pulls cover lost pokes. The read simulation also checks that coming back to the app after any of its histories catches up to the server's state and that live updates flow again |
| SYNC-G-313 | Believed met | Cursor and confirmation | 1, 5 | Every six hours the client asks for a checksum of its workspace and resets it on a mismatch; the server decides the periodic full sync. The checksum covers each object's content, not just its version (findings.md, late findings). The read simulation alters, loses and invents lists in the device's copy over generated histories, and a check then brings it back to the server's state. The personal scope is not checked |
| SYNC-G-314 | Believed met | Cursor and confirmation | none | Broadcasts don't wait on the client's queue; the `OQ-6` bound is unmeasured |
| SYNC-G-315 | Believed met | Cursor and confirmation | 5 | Properties over every type show a reset and a catch-up from any earlier cursor agree, also when transactions commit out of order (derived fields and id order fixed 2026-12-06). The simulation shows the client's catch-up and full load agree with pending task-list edits; other types' pending mutations and older clients are unchecked. Mutation responses name each object's scopes, so the client files them where the server logged them (bug #13 fixed: `scopes.sim.ts`); the protocol 2 replay compares the personal scope as well as the workspace |
| SYNC-G-316 | Believed met | Cursor and confirmation | 5 | Cursor persisted with the object flush and not advanced on apply failure |
| SYNC-G-317 | Believed met | Cursor and confirmation | 5 | Unknown types and failing objects are skipped and recorded; the rest applies and the scope counts as possibly out of date until a clean reset. Not yet shown to the user or reported to the server (`SYNC-G-1005`, `SYNC-G-1102`) |
| SYNC-G-318 | Believed met | Cursor and confirmation | 3, 5 | The client stores and returns the cursor unchanged |
| SYNC-G-319 | Believed met | Cursor and confirmation | 1 | Added 2026-12-06 after a review found a profile edit reloading the workspace and an accepted invite forcing a reset (both fixed). The catch-up property checks that no write in a history, accepting an invite through its service included, makes a pull a reset or fails the checksum; a client test that only a role change reloads the workspace. The read simulation checks that a history which corrupts nothing reports no divergence |
| SYNC-G-320 | Believed met | Cursor and confirmation | none | Added 2026-12-06 after a review found two overlapping first loads wiping a scope and a flush persisting a cursor that moved during its writes (both fixed). The simulation's histories now start extra pulls, leave and return to the app (a flush), and run up to three of these with no time between them; a logged run showed the cursor moving during a flush. Reverting the cursor fix by hand still passes, so either that fix guards nothing a later step doesn't repair, or the histories miss its window: open |
| SYNC-G-401 | Believed met | Cursor and confirmation | 1 | One command in flight, in order, numbered on first send |
| SYNC-G-402 | Believed met | Cursor and confirmation | 1, 5 | Imports never clear pending changes; only confirmation does |
| SYNC-G-403 | Believed met | Cursor and confirmation | none | Pending ends when a sync message for each followed scope includes the mutation, or on rejection. Server half: the mutation-number property checks that a pull from any earlier cursor confirms exactly the mutations applied since, each once, also across compaction (which dropped confirmations until fixed 2026-12-08) |
| SYNC-G-404 | Believed met | Mutation model | 5 | Pending changes with an intent are recomputed against the latest server state on every read; plain field updates carry absolute values, which recompute to themselves |
| SYNC-G-405 | Believed met | Mutation model | 5 | Intent `apply` functions are pure; IDs come from their arguments |
| SYNC-G-406 | Believed met | Mutation model | 5 | The only server-assigned values screens show for objects the user can create are task items' added and completed times, which say "not saved yet" until confirmed; other optimistic creates show only values the user chose |
| SYNC-G-407 | Believed met | Cursor and confirmation | 1, 5 | A late confirmation pulls the scope again; a second wait ends the pending state with a warning |
| SYNC-G-408 | Believed met | Mutation model | 1, 5 | Updates record an intent name, arguments and the touched fields as the user saw them, stored with the command |
| SYNC-G-501 | Believed met | Concurrency | 3, 5 | Every registry entry declares its merge rules by name (`MergeRules`): last writer wins per field, deletion wins, and field groups; a spec checks them all |
| SYNC-G-502 | Believed met | Concurrency | 1 | Event edits send only changed fields and the server leaves the rest; other forms send what their callers set. A property sends two members' edits of random field subsets in random order through the events route, and every field ends with the value last sent for it |
| SYNC-G-503 | Believed met | Concurrency | none | Collection members are separate objects with client IDs |
| SYNC-G-504 | Believed met | Concurrency | none | Updates send base values, long ones as digests; the server notices a replaced value changed since its user saw it and notifies whoever set that value in an update with a base (`sync_field_authors`) with their value. A value set without a base notifies nobody, unless it sets the field back to the value the last author with a base set (findings.md, late findings). A property over three members' generated renames, with and without bases, stale views and members leaving and rejoining checks every notice against that rule. Restoring is a manual edit |
| SYNC-G-505 | Believed met | Concurrency | none | Services validate against the database inside the request |
| SYNC-G-506 | Believed met | Concurrency | 5 | Cross-object rules are unique indexes (one attendance per person per event, one vote per range, one poll per event, one settlement chain), except the host and guest checks, which now run under the event's row lock. A committed property interleaves two devices' RSVPs for members and guests, hosts reassigned included, and no guest is left going while their host declines (seen failing without the lock). Clearing dates against a concurrent poll resolution is not checked |
| SYNC-G-507 | Believed met | Concurrency | none | Moving a task item is one PUT that sets position and list together |
| SYNC-G-508 | Believed met | Concurrency | 1, 5 | A command can be queued as contested; the sync status API and panel show it as not certain until confirmed. No feature enforces a limit yet, so none uses it |
| SYNC-G-509 | Not met | Concurrency | none | New items are appended in server arrival order, so two clients' runs can interleave; keeping runs contiguous needs a sequence CRDT, which `OQ-5` defers until a feature needs ordered insertion |
| SYNC-G-510 | Believed met | Concurrency | 3 | Rules come from a named set; an unknown name fails at boot |
| SYNC-G-601 | Believed met | Rejections | 5 | Rejections roll back at once, are stored with reason and request until dismissed, survive reloads, and can be retried; covered end to end by the offline-queue Playwright test |
| SYNC-G-602 | Believed met | Rejections | none | Skip and continue (`OQ-4`): dependants are rejected on their own by the server and grouped in one report |
| SYNC-G-603 | Believed met | Rejections | 1, 5 | A rejected command is removed and the drain continues |
| SYNC-G-604 | Believed met | Rejections | 1 | A rejected change whose fields someone changed since its user saw them names that person ("… changed it first") |
| SYNC-G-701 | Believed met | Visibility | none | Visibility is per workspace. When the personal scope deletes a workspace, or a pull for it is refused, its data leaves memory and storage, its cursor goes, and the user is told; the app moves off it if it was current. Server half: a property over histories where the viewer joins a second workspace through an invite, leaves it and changes role while its members write checks that the user's scope catches up to exactly what a reset loads, lists the workspace only while they are a member, and that only a member may sync it (seen failing with workspace deletions and upserts dropped from catch-up) |
| SYNC-G-702 | Believed met | Visibility | 1 | A change to the user's own membership reloads that workspace; the cursor carries a digest of the policy code, so a deploy that changes a policy resets every client |
| SYNC-G-703 | Believed met | Visibility | none | A 403 replay is a permanent failure, rolled back and reported |
| SYNC-G-704 | Believed met | Visibility | 5 | A new membership reaches the user's own scope, and the first pull of the workspace's scope sends every object in it. Older clients get the new-member bootstrap until phase E. The access property shows a catch-up from before joining brings the workspace and membership |
| SYNC-G-705 | Believed met | Visibility | none | Visibility changes only with membership, which the log carries in the workspace and the member's own scope, with the workspace row itself. The access property checks the user's scope over joins, leaves, role changes and other members' writes |
| SYNC-G-706 | Believed met | Transparency API | 1, 3, 5 | Online-only actions are declared in `useOnlineOnly`; session management uses it. Other online-only screens still fail after the fact |
| SYNC-G-707 | Believed met | Visibility | 1, 5 | Added 2026-12-06 after a review found accepted invites in the change log but not in the checksum snapshot (fixed: models declare `synced?`, catch-up sends the rest as deletions). The catch-up property compares catch-up, a reset and the checksum over histories of every type, including rows that leave their scope; protocol 3 delivers live changes as catch-up. Older clients' timestamp path is `SYNC-G-302`'s |
| SYNC-G-801 | Believed met | Reset and versioning | 5 | A reset replaces server state only; pending overlays and unconfirmed creates stay and the queue replays on top (probe test). Commands carry their created objects and overlays, so losing the pool cache hides nothing unsent (found by the simulation, fixed 2026-12-08) |
| SYNC-G-802 | Believed met | Reset and versioning | 5 | Protocol version gate with the update-required flow; commands kept. The requests a protocol 2 build recorded from `main` sends when it comes back online apply on the current server as it meant them. Whether older builds ignore what they don't know in what the server sends is unchecked |
| SYNC-G-803 | Believed met | Cursor and confirmation | none | Mutation numbers never expire while the client is signed in (bug #6 fixed) |
| SYNC-G-804 | Believed met | Reset and versioning | 1, 5 | "Reload from the server" in the sync status panel discards local server data and cursors and rebuilds them, keeping the queue, and says so first |
| SYNC-G-805 | Believed met | Reset and versioning | none | `Sync::ForceReset` (`workspace`, `user`, `everyone`) rotates the epochs of every scope, one workspace or one user, and pokes them; run from the console. No selection by client version |
| SYNC-G-806 | Believed met | Operations | 5 | `syncStatus.diagnostics()`: versions, connection, cursors, queue, rejections and problems, without change content; copied from the panel. Not yet loadable into a test harness |
| SYNC-G-807 | Believed met | Reset and versioning | 5 | Rows from protocol 2 replay with their idempotency key; unknown intents fall back to their recorded changes. A protocol 2 session recorded from `main` replays on the current build for every supported version, also from rows lacking `seq` or `protocolVersion`: 34 commands over the task list, task item, event, attendance, guest, poll, vote, chore, expense, settlement and invite routes. Unchecked: routes that need ids only the server makes (settlement transfers, sent invites) or a second member (roles), creating a workspace (bug #13), and command databases before schema 4 |
| SYNC-G-808 | Believed met | Reset and versioning | none | Commands are sent unchanged whether or not a reset happened, so outcomes are the same |
| SYNC-G-901 | Believed met | Multiple tabs | 5 | One tab, elected with a Web Lock, sends every command; the others queue, notify it over a BroadcastChannel and apply the outcomes it reports. Without Web Locks every tab sends |
| SYNC-G-902 | Believed met | Multiple tabs | none | Other devices are separate connections with no special handling |
| SYNC-G-1001 | Believed met | Transparency API | 1, 5 | `syncStatus.objectState`: pending, failed, and changed by someone else since last viewed on this device |
| SYNC-G-1002 | Believed met | Transparency API | 5 | Offline, degraded (slow pongs or failing requests) or connected, from measurements; last contact known; retry now |
| SYNC-G-1003 | Believed met | Transparency API | 5 | Pending changes and rejections are listed in words in the sync status panel; both persist across reloads |
| SYNC-G-1004 | Believed met | Transparency API | 1 | Catch-ups name the user behind each change made by a client; resets are not attributed |
| SYNC-G-1005 | Believed met | Transparency API | 5 | `possiblyOutOfDate`, separate from pending changes; per scope only as far as `syncProblems` and `hasSynced` go |
| SYNC-G-1006 | Believed met | Transparency API | 1 | Pong timeout forces a reconnect; fetches time out |
| SYNC-G-1007 | Believed met | Transparency API | 5 | Flushes report progress; a catch-up is one message, so it has no progress of its own |
| SYNC-G-1008 | Believed met | Transparency API | 5 | `mutationState`: queued, sent, confirmed or rejected, confirmed meaning server state including it arrived |
| SYNC-G-1009 | Believed met | Transparency API | 1, 5 | `everythingSaved` and `waitUntilSaved()`; the panel says when all changes are saved |
| SYNC-G-1010 | Believed met | Transparency API | 1, 3, 5 | Worse shows at once; back to connected after a 10 s hold, doubling per flap within 5 minutes, up to 60 s |
| SYNC-G-1011 | Believed met | Transparency API | 5 | Progress is measured against the commands there were when the flush started |
| SYNC-G-1012 | Believed met | Cursor and confirmation | none | Sync runs over the WebSocket; the service worker has only a precache, no runtime caching |
| SYNC-G-1101 | Believed met | Operations | none | `[SyncMetrics]` log lines time every mutation (lock wait included) and pull, with sizes and outcomes; clients report flush timings. No dashboards or alerts on them yet |
| SYNC-G-1102 | Believed met | Operations | none | Clients report rejections, apply failures, divergence, stuck commands, lost storage and flush timings, queued in localStorage and sent in batches each minute; rate-limited |
| SYNC-G-1103 | Believed met | Operations | 1, 3, 5 | The admin dashboard shows sync clients, report counts for the last day, and the clients reporting most |
| SYNC-G-1104 | Believed met | Operations | none | Request logs carry `client:mutation`; log entries carry the mutation tag; sync messages list confirmed mutations |
| SYNC-G-1105 | Believed met | Operations | 5 | "Copy diagnostics" in the sync status panel |
| SYNC-G-1106 | Believed met | Operations | none | Admin sees clients and their recent reports; sessions record versions. No per-user drill-down yet |
| SYNC-G-1107 | Believed met | Operations | 3 | Reports keep only allow-listed codes and numbers; request logs hold method, path, status and duration with query values redacted |
| SYNC-G-1108 | Believed met | Queue and durability | 5 | Full jitter on command retries and reconnects (bug #7 fixed); periodic full syncs were already jittered |
| SYNC-S-001 | Believed met | Transparency API | 1, 4 | Relies on `SYNC-G-1001` and `SYNC-G-101`. Its end-to-end test failed for the right reasons before two fixes on 2026-12-06: an item added offline was lost when the app closed at once, and a first launch whose `/api/auth/me` answer was lost never started syncing |
| SYNC-S-002 | Believed met | Concurrency | none | Relies on `SYNC-G-501`, `SYNC-G-502`, `SYNC-G-504`, `SYNC-G-1004` |
| SYNC-S-003 | Believed met | Mutation model | none | Relies on `SYNC-G-102`, `SYNC-G-303`, `SYNC-G-401` |
| SYNC-S-004 | Believed met | Concurrency | none | Deletion wins: an edit to a deleted object is rejected by the server and reported with its reason |
| SYNC-S-005 | Believed met | Visibility | none | Relies on `SYNC-G-701`, `SYNC-G-703` |
| SYNC-S-006 | Believed met | Cursor and confirmation | none | Relies on `SYNC-G-102`, `SYNC-G-403` |
| SYNC-S-007 | Believed met | Cursor and confirmation | none | Relies on `SYNC-G-309`, `SYNC-G-803`, `SYNC-G-1005` |
| SYNC-S-008 | Believed met | Reset and versioning | none | Relies on `SYNC-G-101`, `SYNC-G-807` |
| SYNC-S-009 | Believed met | Rejections | none | Relies on `SYNC-G-601`, `SYNC-G-1003` |
| SYNC-S-010 | Believed met | Multiple tabs | none | Relies on `SYNC-G-901`; a Playwright test edits from two tabs at once |
| SYNC-S-011 | Believed met | Cursor and confirmation | none | Relies on `SYNC-G-318`, `SYNC-G-403` |
| SYNC-S-012 | Believed met | Cursor and confirmation | none | Relies on `SYNC-G-302`, `SYNC-G-311` |
| SYNC-S-013 | Believed met | Mutation model | none | Relies on `SYNC-G-101`, `SYNC-G-102` |
| SYNC-S-014 | Not met | Concurrency | none | No feature has a limited spot to contest yet; when one does, its claim is queued as contested (`SYNC-G-508`) and its rejection names who got there first (`SYNC-G-604`) |
| SYNC-S-015 | Believed met | Transparency API | none | Relies on `SYNC-G-104`, `SYNC-G-1002`, `SYNC-G-1007`, `SYNC-G-1010` |
| SYNC-S-016 | Believed met | Initial sync | none | A first load from a link to an event sends that event and its children with the core; lists say when they are still loading |
| SYNC-S-017 | Believed met | Initial sync | none | Relies on `SYNC-G-205`, `SYNC-G-306`, `SYNC-G-307`, `SYNC-G-1009` |
| SYNC-S-018 | Believed met | Reset and versioning | none | Relies on `SYNC-G-804`, `SYNC-G-806` |
| SYNC-S-019 | Believed met | Visibility | none | Relies on `SYNC-G-704`, `SYNC-G-705`, `SYNC-G-302`, `SYNC-G-205` |
| SYNC-S-020 | Believed met | Mutation model | 4 | Relies on `SYNC-G-102`, `SYNC-G-107`, `SYNC-G-303`; covered by the lost-response Playwright tests |
| SYNC-S-021 | Believed met | Local storage and users | none | Relies on `SYNC-G-106`, `SYNC-G-103` |
| SYNC-S-022 | Believed met | Queue and durability | none | Relies on `SYNC-G-108`, `SYNC-G-101`; needs a Playwright scenario |
| SYNC-S-023 | Believed met | Local storage and users | none | Relies on `SYNC-G-105` |
| SYNC-S-024 | Believed met | Cursor and confirmation | none | Relies on `SYNC-G-309` |
| SYNC-S-025 | Believed met | Cursor and confirmation | none | Relies on `SYNC-G-308`, `SYNC-G-302` |
| SYNC-S-026 | Believed met | Rejections | none | Relies on `SYNC-G-601`, `SYNC-G-1003` |
| SYNC-S-027 | Believed met | Transparency API | none | Relies on `SYNC-G-1009`, `SYNC-G-206`, `SYNC-G-1003` |
| SYNC-S-028 | Believed met | Visibility | none | Leaving a workspace says "You left …", from the change's attribution |
