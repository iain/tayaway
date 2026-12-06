# Sync Engine v2: test framework

**Status:** signed off 2026-12-06, with the decisions below.

The sync engine merges only once every spec ID meets its bar in [What counts as covered](spec.md#what-counts-as-covered). Bringing IDs up one at a time with hand-written tests is how 15 bugs got past a report that called them covered. This document describes the shared tooling built first, so that each point of the bar is earned the same way everywhere, and as much of it as possible is checked by a machine instead of recorded by a reviewer.

## Goals

- **One mechanism per point.** Every point of the bar has one way to earn it, used by every ID.
- **Evidence over judgement.** Today only point 2 comes from the tests; points 1, 3, 4 and 5 are a reviewer's entry in the Meets column. The framework moves points 4 and 5 to machine evidence, and makes 3 a matter of naming faults from a fixed list.
- **One fault vocabulary.** The failures in point 3 have the same names in the simulation, in contract tests and in Playwright, so a fault found in one layer can be reproduced in another.
- **Each piece proven on one ID before the next starts.** A pilot ID per component keeps the framework honest without turning into bug hunting.

## Components

### Mutation testing (point 4)

- **Backend:** [evilution](https://github.com/marinazzio/evilution), configured in `backend/.evilution.yml`, targeting the sync code: `lib/sync_*.rb`, `app/services/sync/`, `app/websocket/`, the change-log triggers' Ruby callers and the queued routes.
- **Frontend:** Stryker with the Vitest runner, targeting `src/stores/{websocket,commandQueue,objectPool}.ts` and `src/api/{poolDb,poolPersistence,client}.ts`.
- **What it enforces:** sync code has no unexplained surviving mutant. A survivor is killed by a new test or marked equivalent in place (`# evilution:disable` or `// Stryker disable`) with the reason next to it.
- **How the report uses it:** a mutation run writes JSON; `sync:coverage` reads it and grants point 4 to every ID whose tagged tests ran in it, while the gate holds. Neither tool says which test killed a mutant, so point 4 is a property of the sync code as a whole, not of one ID's tests. That is weaker per ID, and much cheaper than mapping every ID to the lines that provide it.
- **Cost:** full runs nightly and before merge; `--since origin/main` (evilution) and Stryker's incremental mode on pull requests.

### Deterministic simulation (points 2 and 3, client side)

A test-only harness in `frontend/src/test/sim/` that runs the real stores against fakes driven by one seed:

- **Network and WebSocket:** a fake transport behind the `rawApi` and socket seams, delivering, dropping, repeating, reordering and delaying messages as the seed decides.
- **Storage:** `fake-indexeddb`, wrapped so the harness can crash between any two writes and restart the stores from what was stored.
- **Clock:** fake timers, with skew.
- **Server:** an in-memory model of the server's change log, cursors and mutation confirmation. The model is kept honest by the contract corpus below: every request shape it accepts is one the real server was seen to accept.
- **Generation and shrinking:** fast-check (`fc.commands` for user actions, `fc.scheduler` for interleaving in-flight promises). A failure prints the seed and the shrunk history; rerunning with the seed replays it exactly.
- **Invariants:** written once and checked after every step: no acknowledged mutation lost, pool converges to the server model, nothing incomplete shown as complete. A property test tags the IDs whose invariant it checks.

### Server-side properties (points 2 and 3, server side)

- **Registry-driven loops:** helpers that enumerate `ObjectRegistry`, the queued routes and the supported protocol versions, so set-based properties pick up new types without anyone remembering to add them.
- **Generated histories:** `prop_check` for change-log and cursor properties. Its shrinking works through its generator combinators, so a generated history shrinks without extra work; rantly shrinks only a few built-in types.
- **Interleaving:** a helper that drives two real database connections outside DatabaseCleaner's transaction, for `SYNC-G-302`-style races.

### Contract corpus (point 5)

- The frontend suite records every request the client sends (method, path, headers, body, protocol version) into a checked-in corpus under `contracts/`. A test fails when the corpus is stale.
- A backend spec replays the corpus against the real Rack app and records the responses; a frontend spec feeds those responses back through the client.
- Point 5 is granted to an ID whose tagged tests produced or replayed corpus entries, or that has a tagged end-to-end test.

### End-to-end fixtures and the impairment profile (scenario point 3)

- Playwright fixtures with the fault vocabulary's names: `twoClients`, `goOffline`, `dropNextResponse`, `stallWebSocket` (via `page.routeWebSocket`), `skewClock`, `crashAndReload`.
- A second Playwright project runs every `@SYNC-S` test under constant latency and packet loss; a scenario earns point 3 by passing in both projects.

## The fault vocabulary

One list, matching point 3 of the bar, implemented in each layer that can express it:

| Fault | Simulation | Contract | Playwright |
|---|---|---|---|
| Concurrent request | yes | | yes |
| Crash at an `await` / between writes | yes | | `crashAndReload` |
| Message lost, repeated, reordered, delayed | yes | | `dropNextResponse`, `stallWebSocket` |
| Sign-out, user switch, reset, session expiry | yes | | yes |
| Older client, old queue or cache | old fixtures | old protocol versions | upgrade test |
| Size limits, growing encodings | generated | yes | |

## Order

Each step ends with its pilot ID meeting its bar.

1. **Mutation testing**, both halves, wired into the report. Pilot: `SYNC-G-1103` (reporting bar, missing only point 4).
2. **Contract corpus.** Pilot: `SYNC-G-114`, whose bugs were encoding and protocol-version bugs.
3. **Simulation harness.** Pilot: `SYNC-G-101`.
4. **Server-side properties.** Pilot: `SYNC-G-302` (after phase E retires its known gap) or `SYNC-G-319`.
5. **End-to-end fixtures and the impairment profile.** Pilot: `SYNC-S-001`.

Then the workstreams bring the remaining IDs up with the framework, data safety first.

## Decisions

- **The simulation runs against a model server.** It is fast enough for thousands of histories; the contract corpus limits its drift from the real server to response semantics. Running the real backend per history would be truthful but roughly a hundred times slower.
- **Point 4 is a codebase-wide gate**, not mapped per ID: mapping every ID to the code that provides it costs more than the per-ID precision is worth.
- **`prop_check`** is the Ruby property-testing gem.
