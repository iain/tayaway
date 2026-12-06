# Sync Engine v2: test framework

**Status:** signed off 2026-12-06; decisions revised the same day after piloting each tool (see [Evaluation](#evaluation)).

The sync engine merges only once every spec ID meets its bar in [What counts as covered](spec.md#what-counts-as-covered). Bringing IDs up one at a time with hand-written tests is how 15 bugs got past a report that called them covered. This document describes the shared tooling built first, so that each point of the bar is earned the same way everywhere, and as much of it as possible is checked by a machine instead of recorded by a reviewer.

## Goals

- **One mechanism per point.** Every point of the bar has one way to earn it, used by every ID.
- **Evidence over judgement.** Today only point 2 comes from the tests; points 1, 3, 4 and 5 are a reviewer's entry in the Meets column. The framework moves points 4 and 5 to machine evidence, and makes 3 a matter of naming faults from a fixed list.
- **One fault vocabulary.** The failures in point 3 have the same names in the simulation, in contract tests and in Playwright, so a fault found in one layer can be reproduced in another.
- **Each piece proven on one ID before the next starts.** A pilot ID per component keeps the framework honest without turning into bug hunting.

## Components

### Mutation testing (point 4)

- **Backend:** [evilution](https://github.com/marinazzio/evilution), run by `mise run '//backend:mutation'`, which mutates every file mapped to its specs in `backend/.evilution.yml` (`spec_mappings`), so the result always covers all of them. A file holds only sync code; sync code inside a larger file moves to its own (as `Admin::SyncStats` did). It targets the sync code: `lib/sync_*.rb`, `app/services/sync/`, `app/websocket/`, the change-log triggers' Ruby callers and the queued routes.
- **Frontend:** Stryker with the Vitest runner, run by `mise run '//frontend:mutation'` (`frontend/stryker.config.json`), targeting `src/stores/{websocket,commandQueue,objectPool}.ts` and `src/api/{poolDb,poolPersistence,client}.ts`.
- **What it enforces:** sync code has no unexplained surviving mutant. A survivor is killed by a new test, or marked equivalent in place with the reason next to it: `# evilution:equivalent: <reason>` or `// Stryker disable next-line <mutator>: <reason>`. evilution's marker covers every mutant on its line and the next, and a mutant in a method chain belongs to the line the chain starts on, so an equivalent call gets a statement of its own. Prefer code that has no equivalent mutants: `as_hash` and named columns instead of mapping rows by hand removed most of them in `Admin::SyncStats`.
- **How the report uses it:** both tools write JSON with the test that killed each mutant. `sync:coverage` credits a mutated file to every test file that killed one of its mutants, and grants a guarantee point 4 when one of its passing tagged tests is in such a test file and every mutated file that test file is credited with has no survivor. It lists the survivors per file so progress is visible.
- **Own database, one worker:** a backend mutation run needs the test database to itself, and runs on one worker (see [Evaluation](#evaluation)).
- **Cost:** full runs nightly and before merge; on pull requests, evilution's verdict cache (`incremental`) reruns only changed methods, and Stryker's incremental mode does the same.

### Deterministic simulation (points 2 and 3, client side)

A test-only harness in `frontend/src/test/sim/` that runs the real stores against fakes driven by one seed:

- **Server:** the real backend, started once per run like the end-to-end servers. Each history signs up its own user and workspace, so histories don't need a database reset and can't see each other.
- **Network and WebSocket:** a transport between the stores and the real server that holds every request and message, and releases, drops, repeats, reorders or delays them as the seed decides. Because the client only sees what the transport releases, the seed fixes what the client observes, even though the server's timing varies.
- **Storage:** `fake-indexeddb`, wrapped so the harness can crash between any two writes and restart the stores from what was stored. Tests don't mock `idb`: a mock only stores what the test expects it to.
- **Clock:** fake timers, with skew.
- **Generation and shrinking:** fast-check (`fc.commands` for user actions, `fc.scheduler` for interleaving in-flight promises). A failure prints the seed and the shrunk history; rerunning with the seed replays it exactly.
- **Invariants:** written once and checked after every step: no acknowledged mutation lost, pool converges to the server's state, nothing incomplete shown as complete. A property test tags the IDs whose invariant it checks.
- **Point 5 included:** every history crosses the client–server boundary, so a simulation test earns point 5 as well as 2 and 3.

### Server-side properties (points 2 and 3, server side)

- **Registry-driven loops:** helpers that enumerate `ObjectRegistry`, the queued routes and the supported protocol versions, so set-based properties pick up new types without anyone remembering to add them.
- **Generated histories:** [`pbt`](https://github.com/ohbarye/pbt) for change-log and cursor properties, `Pbt.stateful` for model-based ones. A history's steps include the client's actions ("client syncs"), not indexes into the history, so shrinking can delete steps without changing what the rest mean. pbt has no per-run hook: each run rolls back to its own savepoint inside the property.
- **Interleaving:** a helper that drives two real database connections outside DatabaseCleaner's transaction, for `SYNC-G-302`-style races.

### Old-version fixtures (point 3, older clients)

Requests, queued commands and caches written by older client versions, recorded once per protocol version and checked in. The simulation starts histories from them, and a backend spec replays the requests against the real server, for `SYNC-G-802` and `SYNC-G-807`.

### End-to-end fixtures and the impairment profile (scenario point 3)

- Playwright fixtures with the fault vocabulary's names: `twoClients`, `goOffline`, `dropNextResponse`, `stallWebSocket` (via `page.routeWebSocket`), `skewClock`, `crashAndReload`.
- A second Playwright project runs every `@SYNC-S` test under constant latency and packet loss; a scenario earns point 3 by passing in both projects.

## The fault vocabulary

One list, matching point 3 of the bar, implemented in each layer that can express it:

| Fault | Simulation | Server properties | Playwright |
|---|---|---|---|
| Concurrent request | yes | | yes |
| Crash at an `await` / between writes | yes | | `crashAndReload` |
| Message lost, repeated, reordered, delayed | yes | | `dropNextResponse`, `stallWebSocket` |
| Sign-out, user switch, reset, session expiry | yes | | yes |
| Older client, old queue or cache | old-version fixtures | old protocol versions | upgrade test |
| Size limits, growing encodings | generated | generated | |

## Order

Each step ends with its pilot ID meeting its bar.

1. **Mutation testing**, both halves, wired into the report. Pilot: `SYNC-G-1103` (reporting bar, missing only point 4). *Done: Covered, with 0 survivors in `Admin::SyncStats`.*
2. **Server-side properties.** Pilot: `SYNC-G-315`.
3. **Simulation harness**, against the real server. Pilots: `SYNC-G-101`, and `SYNC-G-114`, whose bugs were encoding and protocol-version bugs.
4. **Old-version fixtures.** Pilot: `SYNC-G-807`.
5. **End-to-end fixtures and the impairment profile.** Pilot: `SYNC-S-001`.

Then the workstreams bring the remaining IDs up with the framework, data safety first.

## Decisions

- **The simulation runs against the real server**, with a fresh user and workspace per history. Revised from a model server after measuring it (below).
- **Point 4 is decided per ID**, from the code its tests' files killed mutants in. Planned as a codebase-wide gate because the tools were thought not to name killing tests; both do, and a global gate would have kept every ID from point 4 until all sync code was clean.
- **`pbt`** is the Ruby property-testing gem, replacing `prop_check` after the pilot.

## Evaluation

Each tool was tried on real code on 2026-12-06, with a deliberate break to see whether the tests notice.

- **`prop_check` → `pbt`.** The same convergence property (`SYNC-G-315`) was written in both and run against a break in `Sync::ChangeLog.changes_since` (oldest entry per object instead of newest). Both caught it. `prop_check` shrank to 7 or 10 steps instead of the minimal 4, has no seed to replay a failure, and its `around` hook wraps value generation rather than a run, which made one run take 10 minutes. `pbt` shrank to exactly the four steps in 9 shrinks, printed a seed, and replaying the seed reproduced the same counterexample.
- **Model server → real server.** A fresh user and workspace on a running backend take about 7 ms and a mutation about 2.3 ms, so a 15-step history costs about 50 ms: 100 histories in roughly 5 seconds, not the hundredfold slowdown assumed. A model would have to reimplement merge rules, rejections, permissions and the `Sync-*` headers, which is where the 2026-12-06 review found its bugs; the real server makes those part of every history and earns point 5 for free.
- **fast-check and `fake-indexeddb`.** A model-based test of `poolDb` (`fc.commands`, 100 histories of up to 15 writes) runs in 0.6 s, and found a reintroduced cursor bug with a two-step counterexample and a replay path. It raised `poolDb`'s Stryker score from 9 % to 59 %, because the old spec mocked `idb`, and the survivors that remain list exactly what the model doesn't cover yet: `syncedAt`, pending updates and schema upgrades.
- **Stryker.** Needs `plugins: ["@stryker-mutator/vitest-runner"]`, since plugin discovery doesn't work with aube's isolated `node_modules`. One file takes about 45 s.
- **evilution.** Three things had to change before it gave results: a run needs the test database to itself; RSpec's suite-start truncation, about a second, ran once per mutant, so `MUTATION_RUN` skips it and the task truncates once instead; and with `spec/lib/rate_limiter/pg_store_spec.rb` among the candidate specs, later mutants load no examples, which is one reason the candidate specs are mapped per file rather than taken from the whole suite. The other is cost: with the whole suite as candidates, `lib/sync_mutation.rb` ran for over 25 minutes, because hundreds of route examples execute it. With its mapped specs, `lib/sync_mutation.rb` gives 1,060 mutants in about two minutes on one worker. Four workers were slower (3½ minutes), since each worker's start-up costs more than it saves. The survivors are mostly real gaps: a replayed duplicate's status, the savepoint around a mutation and its recorded outcome, and the client-ID and mutation-ID checks can all be changed without a test failing. With the verdict cache, an unchanged rerun takes 7 s.
