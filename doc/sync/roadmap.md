# Sync Engine v2: roadmap

**Sync Engine v2** is the project that takes the current engine to the one described in [spec.md](spec.md). This is its plan, agreed 2026-11-28.

## Steps

1. **Coverage tooling.** Tag conventions and the report script (see [Coverage](spec.md#coverage)). Then turn [bugs-to-verify.md](bugs-to-verify.md) into expected-failure tests, which also exercises the tooling.
2. **Decisions.** Record the default answers to the easy open questions in the spec, marked as revisitable. Write a short design document for *the protocol redesign* covering the connected one-way doors (`OQ-1`, `OQ-2`, `OQ-3`, `OQ-14`), and get it signed off before writing code (signed off 2026-11-28). See [Answers](spec.md#answers) and [protocol-redesign.md](protocol-redesign.md).
3. **Gap inventory.** Complete it through the coverage report (below), then work through the gaps by workstream.
4. **Test framework.** Build the shared tooling in [test-framework.md](test-framework.md), one component and pilot ID at a time, before bringing the remaining IDs up to the bar.
5. **Coverage sweep and launch.** Bring every guarantee and scenario up to its bar, then ship as one deploy with a maintenance window. The running log, decisions, deploy runbook and what is left are in [launch-notes.md](launch-notes.md).

## Gap inventory

The gap inventory and the coverage report are the same thing, so there is no separate list to keep up to date. Test results come from the tagged tests; for IDs no test settles, the code-read status and every ID's workstream come from [inventory.md](inventory.md).

### Statuses

Every spec ID has one status:

| Status | Meaning | How it shows up |
|---|---|---|
| Failing | A tagged test fails unexpectedly | Tagged failing test |
| Known gap | A test shows the guarantee doesn't hold | Tagged test marked as expected to fail: RSpec `:known_gap`, Vitest `known-gap` tag, Playwright `test.fail()` |
| Not met | Code reading shows it doesn't hold; no test yet | `Not met` in inventory.md |
| Unknown | Can't tell from reading, or not read yet | `Unknown` in inventory.md, or no entry |
| Believed met | Code reading says it holds, but no test proves it | `Believed met` in inventory.md |
| Probed | A tagged test passes, but the ID misses points its bar requires (see [What counts as covered](spec.md#what-counts-as-covered)) | Tagged passing test, with the missing points listed |
| Covered | A tagged test passes and the ID meets every point its bar requires | Tagged passing test, plus a passing property test where the bar includes point 2, mutation testing for a guarantee's point 4, and the remaining points in the Meets column of inventory.md |

Test results always win over inventory.md. Expected-failure tests count as gaps, not coverage, and so does Probed. When a fix makes one pass, the expected-failure marker makes the run fail until the marker is removed, so the inventory updates itself.

### Filling it in

From the cheapest evidence up:

1. Tag existing tests that already prove a guarantee. *Done 2026-11-28.*
2. Turn the suspected bugs into expected-failure tests. *Done 2026-11-28.*
3. Read the code for the remaining IDs and record the result in inventory.md. *Done 2026-11-28.*
4. When a workstream starts, turn its *Not met* entries into known-gap tests, and write probe tests for its *Believed met* and *Unknown* entries until each is *Covered* or a *Known gap*.

### Workstreams

Gaps are grouped by the change that closes them, not by guarantee: one change often closes many. `mise run sync:coverage` counts open gaps per workstream. In order:

1. **Queue and durability:** the fixes that don't need the redesign: session expiry and logout deleting the queue (bug #11), 429 (bug #5), jitter (bug #7). *Done 2026-11-29*, together with the in-flight 409 (bug #4) and undoable deletes (bug #12).
2. **Cursor and confirmation:** phases A–C of [protocol-redesign.md](protocol-redesign.md). *Done 2026-11-29.*
3. **Mutation model:** phase D: intents, base values and replay. *Done 2026-11-29.*
4. **Rejections** and the **Transparency API** (6xx, 10xx): what makes "never surprised" visible. *Done 2026-11-29.*
5. **Local storage and users**, and **Multiple tabs**. *Done 2026-11-29.*
6. **Initial sync**, **Visibility**, **Concurrency**, and **Reset and versioning**. *Done 2026-11-29, except the items below.*
7. **Operations** (11xx). *Done 2026-11-29.*

What happened in each, and why it sometimes differs from the plan, is in [findings.md](findings.md).

### Still open

The coverage sweep before launch tracks what is left in [launch-notes.md](launch-notes.md) ("Left"); `mise run sync:coverage` gives the current state. Beyond that sweep:

- **Phase E, retiring the timestamp path:** done, folded into PR #644, since Sync Engine v2 ships as one deploy with a maintenance window. Protocol 3 is the minimum.
- **`SYNC-S-028`:** Not met by decision: no product action takes away one's own access, so the scenario can't happen (launch notes, decision of 2026-12-09). It needs a test once leaving a workspace or role-limited objects exist.
- **`SYNC-G-509` and `SYNC-S-014`:** Not met by decision. Interleaved insertions need a sequence CRDT, which `OQ-5` defers until a feature needs ordered insertion; no feature has a limited spot to contest yet. When one does, its claim is queued as contested (`SYNC-G-508`).
- **`SYNC-G-406`:** the only server-assigned values screens show for objects the user creates are task items' times, which say "not saved yet". A new screen that shows another server-assigned value must do the same.
- **The 2026-12-06 review's IDs** (`SYNC-G-114`, `SYNC-G-115`, `SYNC-G-319`, `SYNC-G-320`, `SYNC-G-707`): each now has a property test or simulation that checks it; their example tests are still untagged.
- **Infra repository:** the restore runbook must rotate epochs (`UPDATE sync_scopes SET epoch = gen_random_uuid()`), and the admin site's read-only user needs `SELECT` on `sync_clients` and `sync_client_reports`. Both are on the launch's "Needs the owner" list.

The order follows priority: data loss (`SYNC-P-3`) first, then silent incorrectness, then transparency, then operations. Within that, the protocol redesign comes early because later workstreams build on it.

## Test suite

Each gap starts as a failing test, written when its workstream starts or earlier when cheap.

### No Cucumber

Scenarios are written as Playwright tests, not Gherkin:

- The spec is already the human-readable layer; Gherkin would add a third copy of each scenario (spec, feature file, step definitions) to maintain.
- The scenarios involve several clients, going offline, dropped responses and fake clocks, which read better as code with fixtures than as step definitions.
- Playwright gives the same structure: the test title is the scenario title, the tag is `@SYNC-S-nnn`, and `test.step('given …')` / `test.step('when …')` / `test.step('then …')` read like Gherkin.

The investment goes into reusable fixtures instead: `twoClients`, `goOffline()`, `dropNextResponse()`, `stallWebSocket()`, `skewClock()`.
