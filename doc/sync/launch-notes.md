# Sync Engine v2: launch notes

The running log for taking Sync Engine v2 (branch `docs/sync-engine-spec`, PR #644, with phase E from PR #645) to a version that can be announced and launched. Any session should be able to resume from this file alone: read **Now**, then **Plan**.

## Launch shape

Nothing of this PR has been deployed. It ships as one deploy: maintenance mode, every client updates, every client does a full sync. So no compatibility with protocol 2, deployed PWA bundles, old IndexedDB caches or old queued commands is kept. The one duty to old clients: the new version cleans up whatever an older version cached, so no client is left half in one state and half in another.

## Now

Step 5, the coverage sweep. State on 2026-12-09, evening: full `mise run ci` green (backend, 1,890 frontend tests, 326 e2e); the simulation suite passes, the history simulation 60 runs with its new session-expiry steps; incremental Stryker has no survivors. `sync:coverage`: 66 Covered, 11 Believed met, 3 Not met by decision, 48 Probed, no errors. Running: a full evilution run without its cache, to refresh the point-4 input (the last one predates the afternoon's kills).

Next, in order:
1. A test that two identical resends arriving at once run side effects once (`SYNC-G-109` "runs concurrently"; `SYNC-G-102` has one for the route itself).
2. The rest of the Probed list (Left), one guarantee at a time, then the PR description.

Done since the last note (2026-12-09): the full evilution run without its cache has no survivors (7,393 killed, 6 timed out, 1,686 marked equivalent). `SYNC-G-114`: list values in `Sync-Base` (an expense's `participantIds`, an attendance's `days`) now go as the digest of their JSON past 64 characters, on both sides; before, about 210 participants or 420 days passed the 8 KB header cap and every edit was refused. `SYNC-G-308` point 1: the read simulation's `reload` step. Note for the coverage report: a targeted rspec, vitest or Playwright run overwrites its results file in `tmp/sync-coverage/`, so rerun the full suite before `sync:coverage`.

## Plan

1. ~~Divergence checksum over content (`SYNC-G-313`)~~.
2. ~~Fold phase E (PR #645) into this branch~~: `MIN_SUPPORTED_VERSION` 3, broadcasts, topics and `deleted_items` writes gone, gone-lookups from `sync_changes`. Renumber its migration 060, which collides with this branch's.
3. ~~Remove what only protocol 2 needed~~, on both sides: the timestamp catch-up path, the protocol version gate's old branches (`PARTIAL_EVENT_UPDATE_VERSION`, protocol 2 request shapes), idempotency keys for rows queued before mutation numbers, the upgrade simulation's protocol 2 fixtures, `deleted_items` (dropped by a migration).
4. ~~Clean up after an older version on first start~~: its pool cache, command queue and localStorage keys, with a notice if it discards unsent changes.
5. Coverage sweep:
   - property tests for the remaining Probed IDs: simulation steps for sign-out and user switch, server rejections, session expiry, a second user, fake timers (G-103 to G-110, G-115, G-601 to G-604, G-402 to G-408, G-801, G-804); fast-check model tests for G-1002 to G-1011;
   - reviewer points 1, 3 and 5 per ID in the inventory's Meets column;
   - Playwright scenario tests, ~~S-022 first~~;
   - ~~check the personal scope's checksum too~~ (G-313 says per scope; only the workspace was checked);
   - ~~the open G-320 question~~ (the simulation reached the flush-cursor fix's window too rarely; a `leaveAndCrash` step reaches it);
   - ~~put `compact_change_log.rb` under evilution~~ (and thirteen other unmapped sync files).
6. Roadmap tidy-up.
7. Before launch: full `mise run ci`, full Stryker and evilution runs, `mise run sync:coverage`, PR description from `git diff main...HEAD`, runbook, announcement.

## Decisions

- **2026-12-08, the checksum hashes content, with no version gate.** Hashing versions only missed same-version differences. Alternatives were documenting the limit or deferring it; the owner chose content. No gate, since protocol 3 never shipped.
- **2026-12-08, phase E folded into this branch.** PR #645 was stacked on #644 to ship a deploy later, once the fleet had moved to protocol 3. With one deploy there is no fleet to wait for. Its commits were cherry-picked here (migration renumbered to 063); #645 can be closed unmerged. Alternative: merge #645 into this branch, which would have kept its compatibility commits only to remove them again.
- **2026-12-08, idempotency keys removed outright.** Mutation numbers already dedupe every queued command, and nothing else sent the header, so `Idempotency`, its table, its prune and its config went. A 409 "still in flight" can't happen any more: a resend waits on the client's row lock. Alternative: keep it for requests without sync headers; none of those retry. Rows queued by protocol 2 are not translated: step 4 discards and reports them.
- **2026-12-08, one destructive migration in the maintenance window.** `064_drop_protocol_2_tables` drops `idempotency_keys` and `deleted_items` and swaps `audit_log_entries.idempotency_key_hash` for `sync_mutation` (`client:mutation`, from the request context), so audit rows still link to the queued command that made them. It must run with the old app stopped (runbook). Alternative: the two-deploy pattern of `doc/database-migrations.md`, which only buys safety for an old app that won't be running.
- **2026-12-08, an older version's queue is reported, not sent.** A protocol 2 row has no mutation number, and with idempotency keys gone the server can't tell whether one already reached it (its response may have been lost before the maintenance window), and an event update from it reads an emptied description as "keep". So on first start each such row becomes a rejection: shown in the failed-changes count and the sync panel, with "send again" and "dismiss". Its pool cache was already wiped by the cache version (22), and its localStorage keys are all still in use, so nothing else needed cleaning. Alternatives: replay them blind (double-apply risk, the reason idempotency keys existed) or drop them silently (breaks `SYNC-G-103`). The announcement asks users to open the app and let changes sync before the window, so few rows should be affected.
- **2026-12-08, commands keep their `protocolVersion` stamp.** The translation code that read it is gone, but the stamp is what a later protocol bump keys off, and what step 4 uses to recognise rows from before v2.

- **2026-12-08, "per app version" in `SYNC-G-1101` means per protocol version.** The bundle doesn't know its build's commit, so a client can't report one. Every metrics line carries the client's protocol, and the server's deploy commit is in its own logs, which together say which build a line came from as long as protocol and deploys move together. Alternative: inject the commit at build time and send it in a header, which only adds detail if two builds of one protocol are live together, and the forced update prevents that.
- **2026-12-08, snapshots are just their objects.** `PersonalSync` and `WorkspaceSync` still returned protocol 2's full-sync message (`syncType`, `syncedAt`, `workspaceId`) that `Pull` unwrapped, and `PersonalSync` took preloaded workspaces from a handshake that no longer exists. They now return the objects. Alternative: leave the shape, whose fields only produced equivalent mutants.
- **2026-12-09, the launch Stryker run reuses no verdicts.** `--force` still reused 3,260 of 3,368 results from `tmp/stryker/incremental.json`, so the launch run moved that file aside first (54 minutes). Same reasoning as for evilution below. Result: 1 survivor (killed since, a swallowed `TypeError`), 1 runtime error (a mutant that breaks the module at load, which counts as caught), 89 timeouts.
- **2026-12-08, the launch evilution run skips the verdict cache.** `--no-incremental` costs the full run time (about half an hour) but the cache demonstrably kept stale verdicts (findings.md). Alternative: clear `tmp/evilution_cache` before the run, which amounts to the same.
- **2026-12-08, `ConnectionManager#register`, `WorkspaceSync.call`, `SyncPoker` and `Sync::Pull` take everything they need.** (`Sync::Pull`'s `now:` joined them later: its default left mutants only some runs killed.) Their optional arguments (`session_id`, `protocol_version`; a snapshot without a membership) existed only for specs. Required arguments removed a class of equivalent mutants and the membership-less snapshot path, which no production caller used.
- **2026-12-08, equivalent mutants are written out of the code where possible, marked where not.** Per `test-framework.md`: idiomatic forms that leave no equivalent (`#{e}`, `single_value`, `cover?` on a named range, BigDecimal for digits), and a `# evilution:equivalent:` marker on a statement of its own otherwise. A timeout counts as killed in the report, but tests bound their loops so mutants fail fast.
- **2026-12-08, the queue's guarantees get a model of their own.** The history simulation runs the real server but drives the queue only through task-list edits, and can't end a session, switch users or answer a request with a 401. A fast-check model of the queue with its real IndexedDB storage and a fake server that keeps mutation numbers as the real one does covers those, cheaply enough for the unit suite. The fake server is a second implementation of the numbering rule; `sync_mutation_property_spec.rb` checks the real one. Alternative: extend the simulation's transport with sessions and user switches, which would check both halves at once but at seconds per history.
- **2026-12-08, the personal scope is verified without its notifications.** `SYNC-G-313` asks for a check per scope, but only workspaces were checked. A personal snapshot holds a window of the newest notifications, while the pool also keeps older ones the inbox loaded, so a checksum over everything would report divergence on every check after the inbox opened. Server and client both leave notifications out of the personal checksum; the user's own record and workspaces are still compared. Alternatives: send the snapshot's notification window with the checksum so the client can hash the same set (more protocol for objects that are append-only and read-state only), or keep verifying workspaces only (leaves the guarantee unmet for the personal scope).
- **2026-12-08, `SYNC-G-320`'s flush window gets a narrow property, not a deterministic one.** Reverting the flush-cursor fix passed 200 random histories: the window needs a confirming message applied while a flush writes, then a crash before the next flush, and random steps rarely line up. A property built around it (a create, a few events, then leave-and-crash) catches the revert about once in 45 histories, so a default simulation run of 15 catches it about one time in three. The fix is pinned deterministically by its unit test in `poolPersistence.spec.ts`. Alternatives: a scripted simulation that holds the flush's transaction open while a message lands (needs a hook into fake-indexeddb's scheduling, and tests one interleaving only), or raising the property's runs (about 2s each).
- **2026-12-09, sign-out needs the server.** The session cookie is httpOnly, so only the server can end the session; ending it locally alone leaves a device that signs the same user back in on its next start. Offline, sign-out now keeps everything and says so. Alternatives: tear down locally anyway (the bug), or queue the sign-out for later (the device stays signed in meanwhile while showing it isn't).
- **2026-12-09, a lost sign-out finishes on the next 401.** If the sign-out's answer is lost, the app remembers the queued commands the user agreed to lose; a later 401 finishes the sign-out if the queue holds nothing else, and otherwise takes the usual expiry path, which keeps and reports. Alternatives: ask the server at once (still unknown offline), or finish on any later 401 (would drop changes made after the failed attempt, against `SYNC-G-103`).
- **2026-12-09, the simulation counts a mutation as succeeded once the app went quiet after its answer.** A crash between the answer and the queue's delete makes a resend correct, so a resend counts against `SYNC-G-111` only after the app that got the answer went quiet without crashing. Alternative: allow a resend of anything still on disk at the next start, which misses a command wrongly left on disk (that break passed it).
- **2026-12-09, the server refuses a task item move without a position.** It enforces the declared `task_list_id`/`position` group instead of trusting the client. No client sends such a move, and there are no older clients to break. Alternative: put the item at the end of its new list, a second way to say where it goes.
- **2026-12-09, policy refusals are worded on the server.** Every other refusal already carries the server's sentence, so policies do too, from one table in `Policy`, with the code beside it as `reason` (additive in the API). Alternative: map codes to sentences in the client, as it does for permissions it shows before acting; that leaves every other client and the server's own logs with codes, and two places to keep in step.
- **2026-12-09, a test route takes a member out of a workspace.** S-005 needs a member removed while offline, and the product has no way to remove one. `POST /api/test/remove-member` deletes the membership the way the server-side property does, so the scenario tests how the engine handles lost access whatever later removes a member. Alternative: build member removal now, a product feature outside this work.
- **2026-12-09, S-028 is Not met by decision: nothing in the product can trigger it.** No action lets a user take away their own access: there is no leaving or deleting a workspace, and every object syncs to every member whatever their role. So no scenario test can drive it. The client's handling ("You left …", from the change's attribution) is unit-tested in `websocket.spec.ts`, ready for when leaving exists. Alternatives: add a test route that removes a member *as that member* (a scenario test of a feature that doesn't exist), or build "leave workspace" now (a product feature outside this work). Revisit when leaving ships.
- **2026-12-09, an old cache is kept, however old.** The seven-day wipe at start came from protocol 2's timestamp catch-up. Cursors make it unnecessary: a cursor the change log can no longer serve gets a reset (`SYNC-G-309`). The banner's "expired" tier went with it, so every cache over a day old shows "You've been offline for N days". Alternatives: keep the wipe but only online (still a loading screen instead of data that's nearly right), or move the limit past the change log's 30-day retention (still a device-clock rule, and still nothing offline).
- **2026-12-09, a test route compacts the change log as of a later day.** S-007 needs the server's view of a phone gone for weeks. `POST /api/test/compact-change-log` runs the nightly compaction with `now` moved forward; the phone's clock moves with Playwright's clock. Alternative: backdate rows in the database, which tests a past the server never had.
- **2026-12-09, a test route stands in for restoring a backup.** S-024 needs the server to lose rows the clients have, with nothing in the change log about it. `POST /api/test/restore-backup` deletes the given task items with triggers off and rotates every epoch, as the restore runbook does. It doesn't roll back the change log's counter as a real restore would, so the "cursor ahead of the server" check (`SYNC-G-309`) stays with its property test. Alternative: dump and restore the e2e database mid-test, which would stop the servers under the other tests.
- **2026-12-09, redundant announcements stay.** Many services call `Broadcaster.object_changed` for a row the same transaction just wrote (62 call sites; `TaskLists::AddItem` after its insert), so the change log gets two entries for it in one commit. Harmless, as `Broadcaster` says, and it is why an off-by-one break of `ChangeLog.changes_since` that skips the head entry still converged in the S-012 scenario: the object's first entry carried it. The change log specs catch that break. Alternative: audit the 62 calls and drop the ones for rows already written, saving an UPDATE and a log row per write, at the risk of dropping one a permission change needs; no behaviour would change.
- **2026-12-09, a reset says how far it includes the client's mutations (`confirmedUpTo`).** The server processes a client's mutations in order and keeps the last number (`sync_clients.last_mutation_id`), so a reset includes every mutation up to it. The pool's temp marks carry the number their create was sent with, and once a whole load has applied (a reset, or a split first load's last part) it forgets a temp the load left unconfirmed whose number it includes: the object was deleted since. Not at the first part: the history simulation caught a first version that dropped a create the second part carried, with the rename queued on it. Alternatives: list in a reset the client's unacknowledged creates that are gone (a second deletion channel, only for resets), drop every sent create a reset lacks (loses one still on its way), or accept the gap until the resend's answer (catch-up and full load disagree, against `SYNC-G-304`).
- **2026-12-09, a reset keeps every pending change; only confirmation ends one.** `replaceScope` still dropped pending updates stamped (by the phone's clock) no later than the server copy's `updatedAt` (the server's clock), a protocol 2 leftover that `importObjects` had already lost (`SYNC-P-7`, `SYNC-G-403`). A rename made a millisecond before the server touched its list vanished at the next reset while it waited to be sent. The queue ends an overlay when its command is confirmed or rejected, and `retainPending` drops orphans at start, so the reset needs no guess; `PendingUpdate.timestamp` is gone with it. Alternative: compare against the server's time of the command's send (needs the answer, which a queued command doesn't have).
- **2026-12-09, a change to a user's row logs their member in every workspace (migration 065).** A member is serialised from the membership and the user's row, and only the membership was logged, so each service that wrote `users` had to touch every membership itself. The test sign-in route didn't, and the history simulation's new session-expiry step caught a member whose `updatedAt` the change log never carried. A trigger on `users` now touches the memberships, the same way 062 does for derived fields, and the six `object_changed("member", …)` calls are gone, with their comments about topics, the Listener and `WorkspaceSync`. Alternatives: add the announcement to the test route (fixes the symptom; the next service to write `users` forgets again), or serialise the member's `updatedAt` from the membership alone (clients would keep an old name, because a newer copy wouldn't look newer).
- **2026-12-09, "Mark all read" names the notifications it marks.** `PUT /notifications/read-all` takes `ids`. Sent from the queue it can arrive long after the user saw their inbox, and marking everything unread then would mark what came in since. No older client sends it. Alternative: a `before` timestamp, which depends on the device's clock (`SYNC-G-318`'s concern) where ids don't.
- **2026-12-08, full messages say why they reset (`resetCause`).** An extra field, so clients that ignore it are unaffected; the sync panel's diagnostics and the server log show it. Alternative: log the cause only on the server, which leaves a user's diagnostics unable to say why their device reloaded everything.

- **2026-12-09, online-only actions go by the browser's network, not the sync connection.** They are plain requests. The sync status shows a recovery only after a 10-second hold (SYNC-G-1010), and the socket may still be opening, so gating on it refused work that would have succeeded for the first seconds of every page load; full CI caught the passkey and session lists not loading. Alternatives: the unheld socket measurement (still waits for the socket on pages that work without it), or trying the request and explaining a failure after (what G-706 rules out). The cost: on a network that the browser calls online but that reaches nothing, the action fails with an error instead of being disabled first.

## Findings

Findings go in [findings.md](findings.md); this list only points at the ones from the launch work.

- The divergence checksum saw versions, not content (findings.md, late findings).
- Mutation testing skipped fourteen sync server files.
- Delivered health reports were resent every minute (204 parsed as JSON).
- An exception handling a sync message went unseen and unreported.
- The server logs lacked reset causes, protocol, connections and lag; clients didn't report queue backlog.
- The status couldn't say which data set might be out of date.
- A session expiry with a create queued left the app offline on the next start (S-022 scenario).
- A Sync-Base header that wasn't a JSON object answered 500.
- The queue kept sending after a 401 or a 426, in two ways (found by the new queue model).
- A full load dropped the queued edits of a create still waiting to be sent (found by the history simulation).
- Signing out offline tore down local data but left the session alive, and a lost sign-out answer looked like a revoked session that kept the discarded changes (S-021 scenario).
- The impaired Playwright profile let an offline device's requests reach the server.
- A task item moved without a position kept its old list's position.
- A policy refusal reached the user as a code (S-026 scenario).
- A member could send another host's guest while that host declined (RSVP property).
- A workspace the user lost stayed in IndexedDB (S-005 scenario).
- A refused change named only its object's type (S-009 scenario).
- A slow event save closed the editor opened after it (S-002 scenario, impaired).
- The sync panel could only be opened while something was pending (S-027 scenario).
- A cache more than a week old, by the device's clock, was wiped at start (S-007 scenario).
- A link to an event the device hadn't caught up with said "Event not found" (S-017 scenario).
- Pages said "none" before their data had arrived (the every-page property for G-205).
- A notification marked read offline turned unread again (reviewing direct requests for G-706).
- Online-only screens let the user start offline and then failed; the invite page called a good invite invalid (G-706 property).
- A list two members deleted came back on the second, whose delete was answered 410 (tracing the S-004 note).
- A change to a user's row that no service announced left their member's `updatedAt` ahead of the change log (session-expiry step in the history simulation).
- A reset brought back a list deleted elsewhere while the device's create of it waited for an answer (delete-elsewhere step in the history simulation).
- A reset dropped a queued rename whose phone timestamp wasn't later than the server copy's (history simulation, comparing a catch-up with a full load).
- The upgrade simulation ran nothing once `MIN_SUPPORTED_VERSION` reached 3: it only replays fixtures of supported older versions. Step 4 gives the protocol 2 fixture a new job.

## Open questions for the owner

- The Meets ratings made on 2026-12-06, and later ones by agents, haven't been spot-checked by the owner.

## Left

- Guarantees with no tagged test at all, which the report lists as Believed met from the inventory alone: G-109, G-112, G-201, G-306, G-307, G-310, G-311, G-314, G-503, G-505, G-506, G-507, G-602, G-703, G-803, G-808, G-902, G-1012, G-1103, G-1106. G-111, G-203, G-301 and G-304 have since been tagged and are Probed until all their points are in. G-201 doesn't fit a property short of rendering every screen from the cache with the network off.
- Probed guarantees and their missing points, from the report of 2026-12-09 (G-205 and G-706 have their properties since; the report's vitest input predates them): G-101: 1, 3; G-105: 2, 3; G-106: 4; G-110: 2, 3; G-114: 1, 3; G-115: 1, 5; G-201: 1–4; G-203: 1, 4; G-204: 1, 2, 3, 5; G-206: 1–3; G-301: 1, 4; G-302: 4; G-304: 4; G-308: 1, 3–5; G-309: 2–4; G-311: 1–5; G-312: 3, 5; G-313: 3; G-315: 1, 3; G-317: 1–3; G-318: 1, 2, 4; G-319: 3, 5; G-320: 1, 3–5; G-403: 1–3, 5; G-405: 1–3; G-406: 1–3; G-501: 2, 4; G-502: 2, 3, 5; G-504: 1–3, 5; G-508: 2, 3; G-604: 2, 3, 5; G-701: 1–3, 5; G-702: 2, 3, 5; G-704: 1–4; G-705: 1–5; G-801: 1–3; G-802: 1–3; G-803: 1–5; G-804: 2, 3; G-806: 1–3; G-807: 1–3; G-808: 1–5; G-901: 1–3; G-1107: 4. Order of work: refresh every input with full runs, mutation reruns for the point-4-only ones, then one guarantee at a time.
- Mutation testing: the full Stryker run of 2026-12-09 (afternoon, `--force`) left 12 survivors and 2 uncovered mutants, all in code changed that day: the catch-up and arrival checks, online-only gating, naming a change, dropping a lost scope's buffered writes. Ten are killed by new or tightened tests; four are marked with why (JSON drops an undefined requestId, a message without one finds no waiter, resolving twice does nothing, a log line). The incremental rerun: 3,329 killed, none survived; its one error is a mutant (`objectPool.ts:214`) that breaks a module load before any test runs, so it is detected. The full evilution run of the afternoon (9,018 mutants) left 25 survivors, all in code changed that day: the first-load split (`Sync::Prioritize`), a split answer's request name, and the guest host lookup. Tests now kill the real ones (a field holding an id that isn't a reference, an integer focus, the request name on the real last part, a lookup missing either condition); `refers_to_any?` became a plain if/else that needs no nil or string handling. The rest are marked with why (fetch on keys always present, select and filter, flat_map and map! on strings, `private`, merge!). Its 30 timeouts are mutants that make the loop in `Prioritize.under` never end, plus the known `WRITE_CONCURRENCY = 0`: each hangs, so it is caught. A rerun of the three files confirms.
- Mutation testing of the evening's fixes: incremental Stryker left 5 survivors and evilution on `Sync::Pull` 10, all in the new code. Tests now kill the real ones (a rename sent after a create overwriting the create's number, forgetting without telling the screens, numbering a non-temp, another client of the same user, an id that isn't a UUID); the rest went with simpler code (a dead delete, a redundant check, `to_s` on strings). Reruns: Stryker 3,342 killed, none survived; evilution's last survivors were the UUID guard's, killed since.
- Simulation harness, fixed 2026-12-09: the transport counted every sync message as the answer to a pull, so a first load's two parts used up the next scope's count and a check could run before that scope's reset arrived (one run in five of a seed with no task lists, where only permissions differed). Only a pull's last part counts now. Likewise a delete made from the other device now waits for its poke, so a reload check doesn't compare against a state the poke was about to change. And a crash now forgets the successes its app got but never settled, as the `SYNC-G-111` decision intends; the ledger is shared across starts, so the next start's first quiet had counted them, and the resend the crash made correct as a fault (seen once the expiry steps made such crashes common). Its debug log also summarises sync messages (scope, reset, parts, each object's version and whether it has permissions) instead of their first 60 characters.
- Simulation harness leak: a run's app keeps its timers after the run, and callbacks that lose their async context (fake-indexeddb's scheduler) fall back to the latest device. So an old app can send its client id with the next run's user signed in, and the server rightly refuses it (403 "This client belongs to another user", an unhandled rejection in the log). Killing the old transport doesn't reach that path. Harmless to results so far, but a hang there would fail a run by timeout, as one 40-run history run did once. Fix in the harness: carry the device through fake-indexeddb's callbacks, or give each run a fresh module realm.
- Full `mise run ci`, `mise run sync:coverage`, and the PR description from `git diff main...HEAD`.

## Deploy runbook

Sync Engine v2 goes out in one deploy behind a maintenance window. Nothing of it is in production yet, and nothing in it serves protocol 2: older bundles are told to update, and their caches and queues are cleaned up on the first start of the new version.

**Before the day**

1. Send the announcement below at least a day ahead, so people open the app while online and their queued changes go out under the old version.
2. Rehearse the migrations on a copy of production data and time them. `055` backfills `workspace_id` into every synced table with its triggers off, and `062` adds triggers that touch parents. Their run time on real data sets the window's length.
3. Remove `DELETED_ITEMS_RETENTION_DAYS` and `IDEMPOTENCY_KEY_TTL_HOURS` from the production env (`vps/env/` in the infra repo). The settings are gone from the config schema.

**In the window**

1. Put the maintenance page up at the proxy (infra repo), so no request reaches the old app while the schema changes.
2. Take a database backup (`pg_dump`) and keep it until the new version has run for a few days. It is the only way back after migration `064`.
3. Deploy the merged `main`. Migrations `055` to `064` run before the app restarts, as usual. `064` is destructive: it drops `idempotency_keys` and `deleted_items` and the audit log's idempotency hash. That is allowed in this window only.
4. Check that the app starts and `/health` answers, then sign in through the maintenance bypass, if the proxy has one, and make one change on two devices to see it sync.
5. Take the maintenance page down.

**What clients do by themselves**

- A bundle older than protocol 3 gets 426 from every request and socket. It shows the update screen, the service worker fetches the new bundle, and the page reloads.
- The new bundle's first start removes the old pool cache, command queue database and localStorage keys. A queued command from the old version is shown as not sent, with the reason "Saved by an older version of the app and not sent", and the user can send it again. Nothing is dropped silently.
- With no cursors, every scope is loaded whole on the first pull: the forced full sync. The first part of a workspace comes first, so the app is usable before it is complete.

**Watch for the first hour**

- `[SyncMetrics]` lines: `reset=true` with `resetCause=scope` is expected once per client and scope. Many `horizon` or `epoch` causes, or a growing lag, are not.
- Sync reports from clients (`sync_client_reports`): `unhandled`, `divergence` and `storage_lost` should stay near zero, and `queue` backlogs should drain.

**Rollback**

- **During the window, before clients load the new bundle:** restore the backup, deploy the previous image, take the maintenance page down. No client has seen the new version, so nothing else is needed.
- **After clients have loaded it:** fix forward. The new bundle raised the command queue's IndexedDB version from 4 to 6, and an older bundle can't open a newer database, so a device that ran the new version would break on the old one until its site data was cleared. Rolling the server back alone doesn't work either: the new clients speak protocol 3 only. If a rollback is unavoidable, it needs a build of the old app that deletes the newer databases before opening its own. That build doesn't exist; write it before the window if the risk seems worth it.

## Announcement draft

> **Tayaway will be offline for about [N] minutes on [date] at [time].**
>
> We're updating how Tayaway keeps your devices in sync. Afterwards, changes show up faster on everyone's devices, changes made offline are kept safely until they're sent, and if something can't be saved you'll see why.
>
> Before then, please open Tayaway once while you're online, so any changes waiting on your device are sent. After the update the app reloads by itself and loads everything fresh, which can take a moment the first time. If a change from before the update couldn't be sent, the app will show it and let you send it again.

## Needs the owner

- **Review and merge PR #644.** Squash-merge: the PR title is the commit subject. Close PR #645 unmerged: its work is folded into #644 (decision of 2026-12-08).
- **Push to `main` and deploy**, following the runbook above, in an announced maintenance window.
- **Infra repo:** a maintenance page at the proxy for the window; remove `DELETED_ITEMS_RETENTION_DAYS` and `IDEMPOTENCY_KEY_TTL_HOURS` from `vps/env/`; make the restore runbook rotate epochs after a restore (`UPDATE sync_scopes SET epoch = gen_random_uuid()`), so clients reset instead of trusting cursors from after the backup; grant the admin site's read-only user `SELECT` on `sync_clients` and `sync_client_reports`.
- **Production data:** rehearse and time migrations `055` to `064` on a copy; take and keep the backup.
- **Announcement:** fill in the window and send it a day ahead.
- **Spot-check the Meets ratings** in `inventory.md`: they are agents' judgement against spec.md's bar, and nobody else has checked them.
- **Decide on a rollback build**, if fix-forward after the window seems too risky (see Rollback).
