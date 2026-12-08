# Sync Engine v2: launch notes

The running log for taking Sync Engine v2 (branch `docs/sync-engine-spec`, PR #644, with phase E from PR #645) to a version that can be announced and launched. Any session should be able to resume from this file alone: read **Now**, then **Plan**.

## Launch shape

Nothing of this PR has been deployed. It ships as one deploy: maintenance mode, every client updates, every client does a full sync. So no compatibility with protocol 2, deployed PWA bundles, old IndexedDB caches or old queued commands is kept. The one duty to old clients: the new version cleans up whatever an older version cached, so no client is left half in one state and half in another.

## Now

Starting the launch work. The content checksum (`SYNC-G-313`) is done; next is folding phase E into this branch.

## Plan

1. ~~Divergence checksum over content (`SYNC-G-313`)~~.
2. Fold phase E (PR #645) into this branch: `MIN_SUPPORTED_VERSION` 3, broadcasts, topics and `deleted_items` writes gone, gone-lookups from `sync_changes`. Renumber its migration 060, which collides with this branch's.
3. Remove what only protocol 2 needed, on both sides: the timestamp catch-up path, the protocol version gate's old branches (`PARTIAL_EVENT_UPDATE_VERSION`, protocol 2 request shapes), idempotency keys for rows queued before mutation numbers, the upgrade simulation's protocol 2 fixtures, `deleted_items` (dropped by a migration).
4. Clean up after an older version on first start: its pool cache, command queue and localStorage keys, with a notice if it discards unsent changes.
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

## Findings

Findings go in [findings.md](findings.md); this list only points at the ones from the launch work.

- The divergence checksum saw versions, not content (findings.md, late findings).

## Open questions for the owner

- The Meets ratings made on 2026-12-06, and later ones by agents, haven't been spot-checked by the owner.

## Left

Everything in **Plan** from step 2.
