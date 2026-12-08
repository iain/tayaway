# Sync Engine v2: launch notes

The running log for taking Sync Engine v2 (branch `docs/sync-engine-spec`, PR #644, with phase E from PR #645) to a version that can be announced and launched. Any session should be able to resume from this file alone: read **Now**, then **Plan**.

## Launch shape

Nothing of this PR has been deployed. It ships as one deploy: maintenance mode, every client updates, every client does a full sync. So no compatibility with protocol 2, deployed PWA bundles, old IndexedDB caches or old queued commands is kept. The one duty to old clients: the new version cleans up whatever an older version cached, so no client is left half in one state and half in another.

## Now

Steps 1–4 are done. Next is step 5, the coverage sweep.

## Plan

1. ~~Divergence checksum over content (`SYNC-G-313`)~~.
2. ~~Fold phase E (PR #645) into this branch~~: `MIN_SUPPORTED_VERSION` 3, broadcasts, topics and `deleted_items` writes gone, gone-lookups from `sync_changes`. Renumber its migration 060, which collides with this branch's.
3. ~~Remove what only protocol 2 needed~~, on both sides: the timestamp catch-up path, the protocol version gate's old branches (`PARTIAL_EVENT_UPDATE_VERSION`, protocol 2 request shapes), idempotency keys for rows queued before mutation numbers, the upgrade simulation's protocol 2 fixtures, `deleted_items` (dropped by a migration).
4. ~~Clean up after an older version on first start~~: its pool cache, command queue and localStorage keys, with a notice if it discards unsent changes.
5. Coverage sweep:
   - property tests for the remaining Probed IDs: simulation steps for sign-out and user switch, server rejections, session expiry, a second user, fake timers (G-103 to G-110, G-115, G-601 to G-604, G-402 to G-408, G-801, G-804); fast-check model tests for G-1002 to G-1011;
   - reviewer points 1, 3 and 5 per ID in the inventory's Meets column;
   - Playwright scenario tests, S-022 first;
   - check the personal scope's checksum too (G-313 says per scope; only the workspace is checked);
   - the open G-320 question (the simulation doesn't catch a reverted flush-cursor fix);
   - put `compact_change_log.rb` under evilution.
6. Roadmap tidy-up.
7. Before launch: full `mise run ci`, full Stryker and evilution runs, `mise run sync:coverage`, PR description from `git diff main...HEAD`, runbook, announcement.

## Decisions

- **2026-12-08, the checksum hashes content, with no version gate.** Hashing versions only missed same-version differences. Alternatives were documenting the limit or deferring it; the owner chose content. No gate, since protocol 3 never shipped.
- **2026-12-08, phase E folded into this branch.** PR #645 was stacked on #644 to ship a deploy later, once the fleet had moved to protocol 3. With one deploy there is no fleet to wait for. Its commits were cherry-picked here (migration renumbered to 063); #645 can be closed unmerged. Alternative: merge #645 into this branch, which would have kept its compatibility commits only to remove them again.
- **2026-12-08, idempotency keys removed outright.** Mutation numbers already dedupe every queued command, and nothing else sent the header, so `Idempotency`, its table, its prune and its config went. A 409 "still in flight" can't happen any more: a resend waits on the client's row lock. Alternative: keep it for requests without sync headers; none of those retry. Rows queued by protocol 2 are not translated: step 4 discards and reports them.
- **2026-12-08, one destructive migration in the maintenance window.** `064_drop_protocol_2_tables` drops `idempotency_keys` and `deleted_items` and swaps `audit_log_entries.idempotency_key_hash` for `sync_mutation` (`client:mutation`, from the request context), so audit rows still link to the queued command that made them. It must run with the old app stopped (runbook). Alternative: the two-deploy pattern of `doc/database-migrations.md`, which only buys safety for an old app that won't be running.
- **2026-12-08, an older version's queue is reported, not sent.** A protocol 2 row has no mutation number, and with idempotency keys gone the server can't tell whether one already reached it (its response may have been lost before the maintenance window), and an event update from it reads an emptied description as "keep". So on first start each such row becomes a rejection: shown in the failed-changes count and the sync panel, with "send again" and "dismiss". Its pool cache was already wiped by the cache version (22), and its localStorage keys are all still in use, so nothing else needed cleaning. Alternatives: replay them blind (double-apply risk, the reason idempotency keys existed) or drop them silently (breaks `SYNC-G-103`). The announcement asks users to open the app and let changes sync before the window, so few rows should be affected.
- **2026-12-08, commands keep their `protocolVersion` stamp.** The translation code that read it is gone, but the stamp is what a later protocol bump keys off, and what step 4 uses to recognise rows from before v2.

## Findings

Findings go in [findings.md](findings.md); this list only points at the ones from the launch work.

- The divergence checksum saw versions, not content (findings.md, late findings).
- The upgrade simulation ran nothing once `MIN_SUPPORTED_VERSION` reached 3: it only replays fixtures of supported older versions. Step 4 gives the protocol 2 fixture a new job.

## Open questions for the owner

- The Meets ratings made on 2026-12-06, and later ones by agents, haven't been spot-checked by the owner.

## Left

Everything in **Plan** from step 5.
