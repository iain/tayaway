# Sync Engine v2: roadmap

**Sync Engine v2** is the project that takes the current engine to the one described in [spec.md](spec.md). This is its plan, agreed 2026-11-28.

## Steps

1. **Coverage tooling.** Tag conventions and the report script (see [Coverage](spec.md#coverage)). Then turn [bugs-to-verify.md](bugs-to-verify.md) into expected-failure tests, which also exercises the tooling.
2. **Decisions.** Record the default answers to the easy open questions in the spec, marked as revisitable. Write a short design document for *the protocol redesign* covering the connected one-way doors (`OQ-1`, `OQ-2`, `OQ-3`, `OQ-14`), and get it signed off before writing code (signed off 2026-11-28). See [Answers](spec.md#answers) and [protocol-redesign.md](protocol-redesign.md).
3. **Gap inventory.** Complete it through the coverage report (below), then work through the gaps by workstream.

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
| Covered | A tagged test passes | Tagged passing test |

Test results always win over inventory.md. Expected-failure tests count as gaps, not coverage. When a fix makes one pass, the expected-failure marker makes the run fail until the marker is removed, so the inventory updates itself.

### Filling it in

From the cheapest evidence up:

1. Tag existing tests that already prove a guarantee. *Done 2026-11-28.*
2. Turn the suspected bugs into expected-failure tests. *Done 2026-11-28.*
3. Read the code for the remaining IDs and record the result in inventory.md. *Done 2026-11-28.*
4. When a workstream starts, turn its *Not met* entries into known-gap tests, and write probe tests for its *Believed met* and *Unknown* entries until each is *Covered* or a *Known gap*.

### Workstreams

Gaps are grouped by the change that closes them, not by guarantee: one change often closes many. `mise run sync:coverage` counts open gaps per workstream. In order:

1. **Queue and durability:** the fixes that don't need the redesign: session expiry and logout deleting the queue (bug #11), 429 (bug #5), jitter (bug #7). *Done 2026-11-29*, together with the in-flight 409 (bug #4) and undoable deletes (bug #12).
2. **Cursor and confirmation:** phases A–C of [protocol-redesign.md](protocol-redesign.md).
3. **Mutation model:** phase D: intents, base values and replay.
4. **Rejections** and the **Transparency API** (6xx, 10xx): what makes "never surprised" visible.
5. **Local storage and users**, and **Multiple tabs**.
6. **Initial sync**, **Visibility**, **Concurrency**, and **Reset and versioning**.
7. **Operations** (11xx).

The order follows priority: data loss (`SYNC-P-3`) first, then silent incorrectness, then transparency, then operations. Within that, the protocol redesign comes early because later workstreams build on it.

## Test suite

Each gap starts as a failing test, written when its workstream starts or earlier when cheap.

### No Cucumber

Scenarios are written as Playwright tests, not Gherkin:

- The spec is already the human-readable layer; Gherkin would add a third copy of each scenario (spec, feature file, step definitions) to maintain.
- The scenarios involve several clients, going offline, dropped responses and fake clocks, which read better as code with fixtures than as step definitions.
- Playwright gives the same structure: the test title is the scenario title, the tag is `@SYNC-S-nnn`, and `test.step('given …')` / `test.step('when …')` / `test.step('then …')` read like Gherkin.

The investment goes into reusable fixtures instead: `twoClients`, `goOffline()`, `dropNextResponse()`, `stallWebSocket()`, `skewClock()`.
