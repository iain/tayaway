# Sync Engine v2: launch notes

The running log for taking Sync Engine v2 (branch `docs/sync-engine-spec`, PR #644, with phase E from PR #645) to a version that can be announced and launched. Any session should be able to resume from this file alone: read **Goal**, then **Now**.

## Goal

Bring Sync Engine v2 to a version the owner can announce and launch, then stop. Work from spec.md, inventory.md, findings.md, roadmap.md and this file; fix every problem found, at the root, rather than working around old clients (see Launch shape). Don't stop to ask the owner: decide as a careful senior engineer would and record the call under Decisions with its alternatives. Only merging, pushing to `main`, deploying and anything outside this repo (the infra repo, production data, secrets) wait for the owner, under Needs the owner.

**Done when all of these hold:**
- `mise run sync:coverage` shows every guarantee and scenario Covered, except those Not met by a recorded decision. Probed (tests, but not every point of its bar) doesn't count: since 2026-12-10 the criterion is read strictly.
- Full `mise run ci` is green, and full Stryker and evilution runs leave no unexplained survivors.
- The PR description is up to date.
- This file ends with a deploy runbook (maintenance mode, migrations, cache and queue reset, forced full sync, rollback), a short announcement draft for users, and the Needs the owner list.

**Rules:** Conventional Commits, no attribution trailers. Push to `docs/sync-engine-spec` freely; never push to `main`; never amend or force-push pushed commits. TDD, and prove each new test can fail by breaking the code by hand and restoring it from a backup copy. Test output goes to a scratchpad file, never piped into `tail`, `head` or `grep`; runs over two minutes go in the background. Before committing frontend changes: the full frontend suite, `aube exec vue-tsc -b` and `mise run lint`. `export LANG=en_US.UTF-8` for backend runs. Inventory statuses: Believed met, Not met or Unknown only. Code style per CLAUDE.md. Keep this file current and commit it with the work.

**How the work runs (owner's preferences, 2026-12-09 and 2026-12-14):** the session coordinates (checks, commits, pushes, this file) and gives each self-contained task to one sub-agent at a time; they share the test database, the simulation server and the e2e ports. Sub-agents use Sonnet for routine work and Opus for root-cause debugging and design calls. Output stays compact: verdicts and failure lines only.

## Launch shape

Nothing of this PR has been deployed. It ships as one deploy: maintenance mode, every client updates, every client does a full sync. So no compatibility with protocol 2, deployed PWA bundles, old IndexedDB caches or old queued commands is kept. The one duty to old clients: the new version cleans up whatever an older version cached, so no client is left half in one state and half in another.

## Now

Ready for the owner. State on 2026-12-14 (late): every done criterion holds, on the commit that carries this note.

- `mise run sync:coverage`: 124 Covered, 4 Not met by recorded decision (`SYNC-G-509`, `SYNC-G-1106`, `SYNC-S-014`, `SYNC-S-028`), nothing Probed, Unknown or failing.
- `mise run ci` green: 2,444 backend examples (0 failures, 1 pending), 1,990 frontend tests, 331 e2e. The simulation suite, which CI doesn't run: 49 of 49, no unhandled errors, and three full runs in a row green before that.
- Full Stryker (`--force`, then incremental for the last fixes): 3,522 killed, 80 timed out, 0 survived, 0 uncovered; its one error is a mutant (`objectPool.ts:217`) that breaks the module load before any test runs, so it is detected. Full evilution (`--no-incremental`): 8,503 killed, 7 timed out, 1,909 marked equivalent, 0 survived.
- The PR description carries these numbers.

What remains is the owner's: the list at the end of this file. Spec candidates found on the way wait in [spec-candidates.md](spec-candidates.md).

Done since (2026-12-14): the final runs found the `protocol-rack` advisory, two product bugs (a stale pool after a session expiry, a pending list lagging its queue), 23 mutants in pool response processing that no full run had mutated, and five simulation harness defects. All fixed (Findings).

Done since (2026-12-10, night): the two flakes of the first full CI run were a real focus bug in the task list (fixed) and a test racing passkey autofill (fixed), and a repeat found the impaired project's page-load timeout too tight (Findings). The full evilution run found ten survivors in the guest-first fix of `Sync::Prioritize`, Stryker two in the tolerant apply: killed by a test, simplified away or marked with why. Long tasks now go to one sub-agent each, run one at a time, while this session runs checks and commits (they share the test database, the simulation server and the e2e ports).

Done since (2026-12-09, late evening): the `SYNC-G-110` property found the backoff skip and the stale pending list; the `SYNC-G-317` property found a failed reset dropping pending edits; the `SYNC-G-306` property found a deep link's guests sent late; a cached intent that couldn't be recomputed broke reads (`SYNC-G-405`). All fixed (Findings). New properties or tests for G-201, G-204, G-206, G-306, G-307, G-311, G-317, G-405; tests tagged for every guarantee that had none (Left); attendance changes others can refuse are queued as contested; the history simulation gained the user's "Reload from the server" and an operator's forced reset as steps. Evilution on `Sync::Pull` and `Sync::Prioritize`: no survivors.

Done before that (2026-12-09): the full evilution run without its cache has no survivors (7,393 killed, 6 timed out, 1,686 marked equivalent). `SYNC-G-114`: list values in `Sync-Base` (an expense's `participantIds`, an attendance's `days`) now go as the digest of their JSON past 64 characters, on both sides; before, about 210 participants or 420 days passed the 8 KB header cap and every edit was refused. `SYNC-G-308` point 1: the read simulation's `reload` step. `SYNC-G-109`: a resend arriving while its original runs adds no side effect. Note for the coverage report: a targeted rspec, vitest or Playwright run overwrites its results file in `tmp/sync-coverage/`, so rerun the full suite before `sync:coverage`.

## Plan

1. ~~Divergence checksum over content (`SYNC-G-313`)~~.
2. ~~Fold phase E (PR #645) into this branch~~: `MIN_SUPPORTED_VERSION` 3, broadcasts, topics and `deleted_items` writes gone, gone-lookups from `sync_changes`. Renumber its migration 060, which collides with this branch's.
3. ~~Remove what only protocol 2 needed~~, on both sides: the timestamp catch-up path, the protocol version gate's old branches (`PARTIAL_EVENT_UPDATE_VERSION`, protocol 2 request shapes), idempotency keys for rows queued before mutation numbers, the upgrade simulation's protocol 2 fixtures, `deleted_items` (dropped by a migration).
4. ~~Clean up after an older version on first start~~: its pool cache, command queue and localStorage keys, with a notice if it discards unsent changes.
5. ~~Coverage sweep~~ (done: every ID Covered or Not met by decision):
   - property tests for the remaining Probed IDs: simulation steps for sign-out and user switch, server rejections, session expiry, a second user, fake timers (G-103 to G-110, G-115, G-601 to G-604, G-402 to G-408, G-801, G-804); fast-check model tests for G-1002 to G-1011;
   - reviewer points 1, 3 and 5 per ID in the inventory's Meets column;
   - Playwright scenario tests, ~~S-022 first~~;
   - ~~check the personal scope's checksum too~~ (G-313 says per scope; only the workspace was checked);
   - ~~the open G-320 question~~ (the simulation reached the flush-cursor fix's window too rarely; a `leaveAndCrash` step reaches it);
   - ~~put `compact_change_log.rb` under evilution~~ (and thirteen other unmapped sync files).
6. ~~Roadmap tidy-up~~ (286fb3eb, f2f575f3).
7. ~~Before launch~~: full `mise run ci`, full Stryker and evilution runs, `mise run sync:coverage`, PR description from `git diff main...HEAD`, runbook, announcement.

## Decisions

- **2026-12-08, the checksum hashes content, with no version gate.** Hashing versions only missed same-version differences. Alternatives were documenting the limit or deferring it; the owner chose content. No gate, since protocol 3 never shipped.
- **2026-12-08, phase E folded into this branch.** PR #645 was stacked on #644 to ship a deploy later, once the fleet had moved to protocol 3. With one deploy there is no fleet to wait for. Its commits were cherry-picked here (its migration is part of the change-log migration); #645 can be closed unmerged. Alternative: merge #645 into this branch, which would have kept its compatibility commits only to remove them again.
- **2026-12-08, idempotency keys removed outright.** Mutation numbers already dedupe every queued command, and nothing else sent the header, so `Idempotency`, its table, its prune and its config went. A 409 "still in flight" can't happen any more: a resend waits on the client's row lock. Alternative: keep it for requests without sync headers; none of those retry. Rows queued by protocol 2 are not translated: step 4 discards and reports them.
- **2026-12-15, four additive migrations; the drops wait for a later deploy.** The thirteen migrations written as the work went (055 to 067) were flattened into four, in the order that leaves a state the previous release can still use after each one: `055` the client tables (new tables and the nullable `audit_log_entries.sync_mutation`), `056` `workspace_id` on the synced tables, `057` the change log with its triggers, `058` the stamping and derived-field triggers. Nothing is dropped. `idempotency_keys`, `deleted_items` and `audit_log_entries.idempotency_key_hash` stay until the release after this one, when nothing can redeploy the previous image (see "Follow-up release"). Checked: the schema equals the thirteen migrations' apart from those three objects, over seeded data too; down to 054 and up again gives the same schema; and the previous release's own backend specs pass against the migrated database. Alternatives: keep the single destructive migration in the window (replaced the 2026-12-08 decision: it left the backup as the only way back), or drop the tables in the same release behind a second deploy.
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
- **2026-12-09, a change to a user's row logs their member in every workspace (migration 058).** A member is serialised from the membership and the user's row, and only the membership was logged, so each service that wrote `users` had to touch every membership itself. The test sign-in route didn't, and the history simulation's new session-expiry step caught a member whose `updatedAt` the change log never carried. A trigger on `users` now touches the memberships, the same way the other derived-field triggers do, and the six `object_changed("member", …)` calls are gone, with their comments about topics, the Listener and `WorkspaceSync`. Alternatives: add the announcement to the test route (fixes the symptom; the next service to write `users` forgets again), or serialise the member's `updatedAt` from the membership alone (clients would keep an old name, because a newer copy wouldn't look newer).
- **2026-12-09, "Mark all read" names the notifications it marks.** `PUT /notifications/read-all` takes `ids`. Sent from the queue it can arrive long after the user saw their inbox, and marking everything unread then would mark what came in since. No older client sends it. Alternative: a `before` timestamp, which depends on the device's clock (`SYNC-G-318`'s concern) where ids don't.
- **2026-12-08, full messages say why they reset (`resetCause`).** An extra field, so clients that ignore it are unaffected; the sync panel's diagnostics and the server log show it. Alternative: log the cause only on the server, which leaves a user's diagnostics unable to say why their device reloaded everything.

- **2026-12-09, online-only actions go by the browser's network, not the sync connection.** They are plain requests. The sync status shows a recovery only after a 10-second hold (SYNC-G-1010), and the socket may still be opening, so gating on it refused work that would have succeeded for the first seconds of every page load; full CI caught the passkey and session lists not loading. Alternatives: the unheld socket measurement (still waits for the socket on pages that work without it), or trying the request and explaining a failure after (what G-706 rules out). The cost: on a network that the browser calls online but that reaches nothing, the action fails with an error instead of being disabled first.

- **2026-12-09, a create with a taken id is refused.** The services' "idempotent replay" shortcuts (return the row already under the id) predate mutation numbers: a resend now gets its stored outcome before it reaches a service, so a taken id is never a replay. `ClientId.unused` refuses it with a 409, which the queue shows as a rejection. Alternatives: keep the shortcut but check the row is in the requester's workspace (keeps dead code that hides bugs), or give the new row another id (breaks the client's references to its own id).

- **2026-12-09, the convergence bound is watched in production, not asserted in tests.** `OQ-6` sets live updates under 2 s at p95 and a typical catch-up under 5 s. A p95 needs real traffic; CI machines are slower and noisier than phones on a good connection, so a timing assertion would either flake or be set so loose it proves nothing. Tests assert that clients converge (within 30 s), and `SYNC-G-1101`'s `[SyncMetrics]` lines carry convergence lag for production. Alternative: a timing test with a CI-specific bound, rejected for the reasons above.

- **2026-12-09, no per-client admin page for launch (`SYNC-G-1106` Not met).** The guarantee asks operators to see, per client, its cursor, last contact, versions, outstanding acknowledgements and recent rejections. The admin dashboard shows client counts, report counts and the clients reporting most; cursors live only on the client. For launch, a user's "Copy diagnostics" (client id, cursors, pending and rejected commands with their numbers, versions) plus request logs and audit rows tagged `client:mutation` answer the same questions for any client someone asks about. Alternatives: build a per-client admin page now (a day of work outside the sync path, before any traffic shows what operators look for), or store cursors server-side (more writes on every pull for a view nobody has used yet). Revisit once the first support cases come in.

- **2026-12-09, attendance changes that others can refuse are queued as contested.** A guest going is refused if their host has declined meanwhile, and a member's decline is refused if a guest of theirs goes or they have expenses (`SYNC-G-506`), so both show as "not certain yet" until confirmed (`SYNC-G-508`). A member going and a guest's decline can't be refused by anyone else's change, so they stay plain. Alternative: mark every attendance change contested, which would make the label meaningless.

- **2026-12-10, a reset applies in one step, however large.** The `SYNC-G-307`/`G-311` property of the pool found that `replaceScope` inserted more than 200 objects in chunks a task apart, so the app could show part of a reset, and a delete landing between chunks needed its own tracking not to be undone. Now it runs in one synchronous step, as merges already did; a 5,000-object reset took 7 ms in node. Alternatives: build the new state off to the side in chunks and swap it in at once (keeps the main thread free, but a merge arriving meanwhile has to be applied to both copies: more code for a cost not seen); keep chunking and mark the scope incomplete until the last chunk (pages would still see a mix of old and new). The connectivity guidelines now say so.
- **2026-12-10, Probed guarantees are brought to Covered.** The done criterion's "covered or believed met with tests" is read strictly: each of the 28 Probed IDs gets the property, injected failures, boundary test or mutation coverage it lacks, one sub-agent per group, one after another (they share the test database, simulation server and e2e ports).

- **2026-12-14, multiple tabs rely on Web Locks.** One tab per browser sends, elected with a Web Lock. Without Web Locks every tab sends, and the tab simulation showed a tab starting again could resend another tab's create under a new number, which the server refuses as a duplicate. Every browser the build targets has Web Locks (Vite 8's default target: Chrome 111, Firefox 114, Safari 16.4; Web Locks came in Chrome 69, Firefox 96, Safari 15.4), and production is HTTPS, where they're available, so `SYNC-G-901` holds wherever the app is supported and the lock-free path stays only so an older browser works in one tab. Alternatives: elect a tab over BroadcastChannel and localStorage leases (racy, and code for unsupported browsers only); refuse to start without Web Locks (turns away an older browser that works fine in one tab).

## Findings

Findings go in [findings.md](findings.md); this list only points at the ones from the launch work.

- The divergence checksum saw versions, not content (findings.md, late findings).
- Mutation testing skipped fourteen sync server files.
- Delivered health reports were resent every minute (204 parsed as JSON).
- An exception handling a sync message went unseen and unreported.
- Two e2e flakes in the full CI run of 2026-12-09, night. `SYNC-S-020`: when an added item's request settled late (lost, then queued), the add field took focus back and so closed, and saved, the editor of another item the user had started renaming (`TaskListCard.vue`, `handleAddItem`'s `finally`). A user on a slow network can hit it. The passkey sign-in test (`SYNC-G-115`) raced Chrome's virtual authenticator, which answers the login page's passkey autofill without a click: a test problem only. Repeating S-020 then failed once on the `impaired` project: two lost requests and two 3 s stalls of the socket made Bob's first load take just over the flat 10 s page-load timeout. The client did right (quick retries, waited on a live socket, which spec.md doesn't yet call stalled), so scenarios now wait twice as long for a page on that project (`pageLoadTimeout()` in `e2e/fixtures.ts`).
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
- List values went in `Sync-Base` whole, and the digest cut-off counted characters rather than encoded bytes. Participants are capped at 100, so an expense's list alone stayed near 4 KB, but a very long event's chosen days, or several fields of accented text or emoji (up to 384 bytes each), could pass the 8 KB header cap and have every edit refused (`SYNC-G-114`, 2026-12-09). Each field now costs at most about 150 bytes.
- Creating a task list, task item, chore or chore assignment with an id that already existed returned that row to the requester, from any workspace: anyone who knew an id (a former member, say) could read the object by "creating" it. A chore roster with a taken id was silently given another, so the client never saw its own id confirmed (`SYNC-G-203`, `SYNC-G-701`, 2026-12-09).

- A drain asked for again while a replay was out (by a new edit, say) resent a change that had just failed temporarily at once, past the backoff and the server's Retry-After, so a struggling server got hit harder and the stuck mark came an attempt late. A change made during a drain was also missing from the pending list until the drain ended (the `SYNC-G-110` property, 2026-12-09). A drain now ends at a temporary failure and leaves the next pass to its retry, and a change queued behind a drain is listed at once.

- A reset that couldn't apply whole (one object failing) first emptied the scope and then merged the rest one by one, so the user's own pending changes to objects the reset brought again were thrown away (the `SYNC-G-317` property, 2026-12-09). It now tries each arriving object, then replaces the scope with the ones that applied.

- A deep link's first part held a going guest's attendance but not the guest, while saying the event had arrived whole, so the RSVP list could show an attendance without its guest until the rest came (`SYNC-G-306` property over first loads, 2026-12-09). What the event's objects refer to now comes first too.

- A replayed answer could bring back a list deleted since: a device that missed the delete's message got its own create's stored answer on resend and put the list back (devices simulation, seed 1063373249, 2026-12-14). Pool processing now skips what the scope has moved past. The same day a debug `process.stderr.write` left in the socket store broke the app in a browser; ESLint now forbids `process` in app code.

- After a session expired the app went on listing the previous user's objects: resetting the pool didn't bump its per-type versions, so memoized lists and the screens reading them stayed stale (history simulation, 2026-12-14, `SYNC-G-106`).

- The pending list in the diagnostics snapshot only followed IndexedDB on a later re-read, so a rejected direct send or a cancelled held command stayed listed after it was gone (history simulation, 2026-12-14, `SYNC-G-806`). A command is now listed when stored and unlisted when removed.

- `protocol-rack` 0.23.0 got a high advisory on 2026-12-13 (GHSA-rqf6-ghmm-r36j, connections left open on a failed body read); updated to 0.23.1.

- Simulation harness, fixed 2026-12-14: a crashed start's timers and dynamic imports reached the next start's module registry (the "useAuthStore is not a function" rejections); the quiet check ignored IndexedDB work, so a step under load ended before the app had sent anything; a crash in a "together" step was settled against no edit; a closed tab's stop signal ("The tab is gone") reached vitest as an unhandled error. Three full simulation runs in a row then passed. Under extreme CPU load (ten busy loops on top of Stryker) the harness's 40 ms quiet window still isn't enough; ordinary load is fine.

## Open questions for the owner

- Spec candidates found during the launch work wait in [spec-candidates.md](spec-candidates.md): how slow a first load may be on a bad network (the guarantee that sync never takes the user's place, the Web Locks platform assumption and the scenario for a delete on another device while this one missed a message were promoted on 2026-12-15). The owner promotes them into spec.md later, with tests tagged then.

- The Meets ratings made on 2026-12-06, and later ones by agents, haven't been spot-checked by the owner.

## Left

Nothing for launch. Optional, after it:

- Promote the entries of [spec-candidates.md](spec-candidates.md) into spec.md and tag their tests.
- The simulation harness assumes the app reacts within 40 ms of its last IndexedDB work; under extreme CPU load (ten busy loops on top of Stryker) that fails. Ordinary load, including a full Stryker run alongside, is fine.
- History of the sweep (mutation runs, harness fixes) is in Findings and the commit log.

## Deploy runbook

Sync Engine v2 goes out in one deploy behind a maintenance window. Nothing of it is in production yet, and nothing in it serves protocol 2: older bundles are told to update, and their caches and queues are cleaned up on the first start of the new version.

**Before the day**

1. Send the announcement below at least a day ahead, so people open the app while online and their queued changes go out under the old version.
2. Rehearse the migrations on a copy of production data and time them. `056` backfills `workspace_id` into every synced table with its triggers off, and `058` adds triggers that touch parents. Their run time on real data sets the window's length.
3. Remove `DELETED_ITEMS_RETENTION_DAYS` and `IDEMPOTENCY_KEY_TTL_HOURS` from the production env (`vps/env/` in the infra repo). The settings are gone from the config schema.

**In the window**

1. Put the maintenance page up at the proxy (infra repo), so no request reaches the old app while the schema changes.
2. Take a database backup (`pg_dump`) and keep it until the new version has run for a few days. No migration in this release is destructive, so it is a precaution, not the only way back.
3. Deploy the merged `main`. Migrations `055` to `058` run before the app restarts, as usual. Each is one transaction, so one that fails leaves the database at the one before it, which the previous release can still use. None drops anything.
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

- **During the window, before clients load the new bundle:** deploy the previous image and take the maintenance page down. The migrated schema stays: it only adds, and the previous release's backend specs pass against it. Restore the backup only if something outside Postgres damaged data. No client has seen the new version, so nothing else is needed. Deletions made while the new version ran leave no `deleted_items` row, so an old client asking for one gets 404 where it would have got 410.
- **After clients have loaded it:** fix forward. The new bundle raised the command queue's IndexedDB version from 4 to 6, and an older bundle can't open a newer database, so a device that ran the new version would break on the old one until its site data was cleared. Rolling the server back alone doesn't work either: the new clients speak protocol 3 only. If a rollback is unavoidable, it needs a build of the old app that deletes the newer databases before opening its own. That build doesn't exist; write it before the window if the risk seems worth it.

## Follow-up release

Held back from this release so that the previous image can still be redeployed against the migrated database. Ship it once the new version has run for a few days and a rollback is no longer on the table.

- **Migration `059_drop_protocol_2_tables`**, destructive, so it goes out on its own and only after the previous release can no longer run. Not in `db/migrations` yet:

  ```ruby
  Sequel.migration do
    up do
      drop_table(:idempotency_keys)
      drop_table(:deleted_items)
      alter_table(:audit_log_entries) do
        drop_column :idempotency_key_hash
      end
    end

    down do
      alter_table(:audit_log_entries) do
        add_column :idempotency_key_hash, String, null: true, fixed: true, size: 64
      end
      create_table(:deleted_items) do
        column :id, :uuid, primary_key: true, default: Sequel.lit("gen_random_uuid()")
        column :workspace_id, :uuid, null: false
        String :object_type, null: false
        column :object_id, :uuid, null: false
        column :deleted_at, :timestamptz, null: false, default: Sequel::CURRENT_TIMESTAMP
        column :deleted_by, :uuid, null: true
        index %i[workspace_id deleted_at]
        index %i[object_type object_id]
      end
      create_table(:idempotency_keys) do
        String :idempotency_key_hash, null: false, fixed: true, size: 64
        foreign_key :user_id, :users, type: :uuid, null: false, on_delete: :cascade
        String :request_fingerprint, null: false
        Integer :response_status, null: false
        String :response_body, null: false, text: true
        column :created_at, :timestamptz, null: false
        primary_key %i[user_id idempotency_key_hash]
        index :created_at
      end
    end
  end
  ```

- Nothing else reads these tables: the code stopped using them in this release, and the settings that pruned them are gone from the config schema.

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
- **Infra repo, request size:** check the proxy allows request bodies of at least 64 KB and header lines of 8 KB. The largest valid body is about 25 KB (a 5,000-character text in four-byte characters); the app itself sets no body limit (`SYNC-G-114`).
- **Production data:** rehearse and time migrations `055` to `058` on a copy; take and keep the backup.
- **Announcement:** fill in the window and send it a day ahead.
- **Spot-check the Meets ratings** in `inventory.md`: they are agents' judgement against spec.md's bar, and nobody else has checked them.
- **Decide on a rollback build**, if fix-forward after the window seems too risky (see Rollback).
