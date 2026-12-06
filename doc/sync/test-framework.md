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
- **How the report uses it:** both tools write JSON with the test that killed each mutant, and each mutation task then names the method or function every mutant sits in (`scripts/sync-coverage/units.rb` with Prism, `units.ts` with the TypeScript compiler). `sync:coverage` credits a mutated method to every test file that killed one of its mutants, and grants a guarantee point 4 when one of its passing tagged tests is in such a test file and every method that test file is credited with has no survivor. Per method, a guarantee waits only on the code its tests exercise: per file, `SYNC-G-315` waited on the full-sync jitter, checksums and confirmations that share `Sync::Pull` with it. Crediting stays per test file, since evilution names only the first example that killed a mutant, so IDs whose tests share a spec file still share their methods' survivors. The report lists the survivors per file so progress is visible.
- **Own database, one worker:** a backend mutation run needs the test database to itself, and runs on one worker (see [Evaluation](#evaluation)).
- **Cost:** full runs nightly and before merge; on pull requests, evilution's verdict cache (`incremental`) reruns only changed methods, and Stryker's incremental mode does the same.

### Simulation (points 2, 3 and 5, client side)

A test-only harness in `frontend/src/test/sim/` that runs the app's real stores, started as the app starts them (`startSync`), against the real backend. `mise run '//frontend:sim'` runs it.

- **Server:** the real backend on port 9294 with its own database, `tayaway_sim`, started by the run if it isn't already up. Each history signs up its own user and workspace, so histories don't need a database reset and can't see each other.
- **Transport** (`transport.ts`): requests and socket messages reach the server at once; what comes back (a response, a socket opening, a server message, a socket closing) is held until the history delivers or drops it. HTTP responses can be delivered in any order. A socket's events keep their order, and a socket loses messages only by breaking: dropping its next event closes it. Between steps the transport waits until it is quiet: nothing in flight, no pull unanswered, and nothing new for 40 ms.
- **Crash** (`client.ts`, `storage.ts`): kills the transport, copies the device's IndexedDB (`fake-indexeddb`) and localStorage into fresh ones, and starts every module again with `vi.resetModules()`. A copy can leave out a database, as eviction would. Tests don't mock `idb`: a mock only stores what the test expects it to.
- **One device per start** (`setup.ts`): a crashed start's code keeps running (a reconnect timer, a debounced write). `fetch`, `WebSocket`, `indexedDB` and `localStorage` resolve through `AsyncLocalStorage` to the start whose code reads them, and each start loads its own pinia, so what a crashed start still does reaches only its own dead transport and storage. Without this, a crashed start's websocket store reconnected through its successor's transport and the two closed each other's sockets for ever.
- **Generation and shrinking** (`history.sim.ts`): fast-check generates a list of steps: create, rename or delete a task list; deliver or drop one held response or event; break the sockets; crash. A step picks its target by index among what exists when it runs, so shrinking can drop any step. A failure prints the seed and path; `SIM_SEED` and `SIM_PATH` replay it, `SIM_RUNS` sets the number of runs, `SIM_DEBUG=1` logs every arrival and delivery. A run over 20 s counts as a failure, so a hang shrinks like any other.
- **Invariants,** checked once the history ends:
  - `SYNC-G-315`, pending mutations included: the client restarts twice with writes blocked, so the server's state holds still: once from all it stored (catch-up from its cursors), once without its pool cache (loading everything). Both show the same local state, pending changes applied.
  - `SYNC-G-101`: after a restart with the network healed, the queue empties, the server holds exactly the task lists the user's accepted edits describe, and the client's server copies equal what a fresh load of the scope receives.
- **Point 5 included:** every history crosses the client–server boundary, so a simulation test earns point 5 as well as 2 and 3.
- **Not yet:** fake timers and clock skew (reconnect backoff and the cache's write-behind run in real time, so a replayed seed can take another path where timing matters); crashing between two IndexedDB writes rather than at a quiet point; other users and other devices.

### Server-side properties (points 2 and 3, server side)

- **Generated histories** (`SyncHistory`, `backend/spec/support/sync_history.rb`): steps that create, update or delete a row of any type in `ObjectRegistry`, rename a member, or let a client sync. The types come from the registry, so a new type fails every property until `SyncHistory::WAYS` says how to make one. A step picks its row, parent and author by index among the rows that exist when it runs, so shrinking can drop any step without changing what the rest mean; a write the schema refuses does nothing. Writes go straight to the tables, since the triggers must log every writer (`SYNC-G-310`), except to `users`, which has no trigger and goes through its services.
- **A seeded world:** each run starts from a workspace holding a row made every way `WAYS` knows, by different members, before the first client syncs. Without it, 15 random steps rarely build the chains that derived fields need (event, poll, date range), and the property caught 3 of 15 deliberately broken dependencies; with it, all 15. Rows by one author mask each other's derived fields (an expense hides a host's going guests), hence the different members.
- **Runs:** [`pbt`](https://github.com/ohbarye/pbt) through `SyncProperty.assert`, which rolls each run back to its own savepoint, as pbt has no per-run hook, and replays a failure with `PBT_SEED=<seed>`.
- **Interleaving** (`SyncInterleaving`, `backend/spec/support/sync_interleaving.rb`): writers on their own connections, paused mid-transaction and resumed in the order the test gives, so transactions commit in another order than they began, with client syncs in between. A writer waiting on another's lock counts as paused, so lock waits don't hang the test. Examples using it are tagged `committed: true`, which swaps the cleaner's transaction for truncation, since other connections can't see an uncommitted example.
- **Registry-driven loops:** the queued routes and the supported protocol versions, for the properties of later steps.

### Old-version fixtures (point 3, older clients)

What an older build leaves on a device, recorded from that build's own code and checked in (`frontend/src/test/upgrade/`).

- **Recording:** `mise run '//frontend:record-fixture' <git ref> protocol-<n>` checks out the ref in a temporary worktree, copies `record.recorder.ts` and `../sim/storage.ts` into it, and runs the recorder there with that build's stores. The recorder seeds the pool with a fixed world, makes edits offline (a request that fails as a lost network does), lets the cache's write-behind finish, and writes IndexedDB, localStorage, the world and each edit's expected effect to `fixtures/protocol-<n>.json`. It uses only store functions every build since protocol 2 has.
- **Replay** (`upgrade.sim.ts`, in the simulation run): builds the fixture's world on the real server, maps every id in the fixture onto it (the user, workspace and member onto the signed-up ones, any other id onto a fresh one, so a fixture replays any number of times), starts the current build from the fixture's storage, and checks that every edit took effect, nothing is pending or rejected, and the client holds what the server holds.
- **Every supported version:** the replay reads `ClientProtocol::MIN_SUPPORTED_VERSION` from the backend and expects a fixture for every version from it up to the current one, so raising `PROTOCOL_VERSION` fails until the last build of the old version is recorded.
- **Older builds of a protocol:** rows from before a field existed lack it (`StoredCommand` names them), so each fixture also replays with `seq`, `protocolVersion` or both removed.
- **Not yet:** requests an older build sends, replayed against the server for `SYNC-G-802`; the queued routes beyond the seven the protocol 2 fixture records (task lists, task items, events); command databases from schema versions before 4.

### End-to-end fixtures and the impairment profile (scenario point 3)

- **Fixtures** (`e2e/fixtures.ts`): a scenario imports `test` from there. `twoClients` signs in two members of one workspace, each on a browser context of their own, as two devices; each member can `open` the app at a path, `leave` it (close the page, keeping what the device stored), `goOffline` and `goOnline`. The rest of the vocabulary (`dropNextResponse`, `stallWebSocket`, `skewClock`, `crashAndReload`) joins as the scenarios that need it are written.
- **The impairment profile:** the `impaired` Playwright project runs every test whose title or tags name a `SYNC-S` ID again, with the `impairment` option set to `STANDING_PROFILE`: 150–300 ms on every API request and WebSocket message, 10 % of API requests lost (half before the server, half after it answered), and a WebSocket direction stalling for 3 s after 2 % of messages. Losses come from a generator seeded by the test, so a run repeats. Only paths under `/api/` and `/ws` are impaired: the dev server serves the app's own modules from `/src/api/`.
- **How the report uses it:** a scenario gets point 3 when its end-to-end test passes in `impaired` and in another project; the inventory can no longer grant it.

## The fault vocabulary

One list, matching point 3 of the bar, implemented in each layer that can express it:

| Fault | Simulation | Server properties | Playwright |
|---|---|---|---|
| Concurrent request | yes | | yes |
| Crash at an `await` / between writes | yes | | `leave`; `crashAndReload` |
| Message lost, repeated, reordered, delayed | yes | | the `impaired` project; `dropNextResponse`, `stallWebSocket` |
| Sign-out, user switch, reset, session expiry | yes | | yes |
| Older client, old queue or cache | old-version fixtures | old protocol versions | upgrade test |
| Size limits, growing encodings | generated | generated | |

## Order

Each step ends with its pilot ID meeting its bar.

1. **Mutation testing**, both halves, wired into the report. Pilot: `SYNC-G-1103` (reporting bar, missing only point 4). *Done: Covered, with 0 survivors in `Admin::SyncStats`.*
2. **Server-side properties.** Pilot: `SYNC-G-315`. *Built: generated histories over every type, the seeded world and interleaving. `SYNC-G-315`'s server half holds across generated and interleaved histories; its "pending mutations included" clause and point 5 need the simulation (step 3), and its older clients the fixtures (step 4).*
3. **Simulation harness**, against the real server. Pilots: `SYNC-G-101`, and `SYNC-G-114`, whose bugs were encoding and protocol-version bugs. *Built: generated task-list histories with drops, broken sockets and crashes check `SYNC-G-101`, `SYNC-G-114` for names and `SYNC-G-315` with pending mutations. Crashing at every `await`, fake timers and other users come next; `SYNC-G-114`'s headers near their limit need a type with more fields than a task list.*
4. **Old-version fixtures.** Pilot: `SYNC-G-807`. *Built: a protocol 2 session recorded from `main`, replayed by the current build for every supported version and for older row shapes. Every queued route, and the requests old builds send (`SYNC-G-802`), come next.*
5. **End-to-end fixtures and the impairment profile.** Pilot: `SYNC-S-001`. *Built: `twoClients` and the offline fixtures, the `impaired` project, and point 3 from it in the report. `SYNC-S-001` passes in both projects after two fixes it forced.*

Then the workstreams bring the remaining IDs up with the framework, data safety first.

## Decisions

- **The simulation runs against the real server**, with a fresh user and workspace per history. Revised from a model server after measuring it (below).
- **Point 4 is decided per ID and per method**, from the methods its tests' files killed mutants in. Planned as a codebase-wide gate because the tools were thought not to name killing tests; both do, and a global gate would have kept every ID from point 4 until all sync code was clean. Then per file, until the `SYNC-G-315` pilot showed one guarantee waiting on the survivors of every other guarantee in a shared file.
- **`pbt`** is the Ruby property-testing gem, replacing `prop_check` after the pilot.

## Evaluation

Each tool was tried on real code on 2026-12-06, with a deliberate break to see whether the tests notice.

- **`prop_check` → `pbt`.** The same convergence property (`SYNC-G-315`) was written in both and run against a break in `Sync::ChangeLog.changes_since` (oldest entry per object instead of newest). Both caught it. `prop_check` shrank to 7 or 10 steps instead of the minimal 4, has no seed to replay a failure, and its `around` hook wraps value generation rather than a run, which made one run take 10 minutes. `pbt` shrank to exactly the four steps in 9 shrinks, printed a seed, and replaying the seed reproduced the same counterexample.
- **Model server → real server.** A fresh user and workspace on a running backend take about 7 ms and a mutation about 2.3 ms, so a 15-step history costs about 50 ms: 100 histories in roughly 5 seconds, not the hundredfold slowdown assumed. A model would have to reimplement merge rules, rejections, permissions and the `Sync-*` headers, which is where the 2026-12-06 review found its bugs; the real server makes those part of every history and earns point 5 for free.
- **fast-check and `fake-indexeddb`.** A model-based test of `poolDb` (`fc.commands`, 100 histories of up to 15 writes) runs in 0.6 s, and found a reintroduced cursor bug with a two-step counterexample and a replay path. It raised `poolDb`'s Stryker score from 9 % to 59 %, because the old spec mocked `idb`, and the survivors that remain list exactly what the model doesn't cover yet: `syncedAt`, pending updates and schema upgrades.
- **Stryker.** Needs `plugins: ["@stryker-mutator/vitest-runner"]`, since plugin discovery doesn't work with aube's isolated `node_modules`. One file takes about 45 s.
- **evilution.** Three things had to change before it gave results: a run needs the test database to itself; RSpec's suite-start truncation, about a second, ran once per mutant, so `MUTATION_RUN` skips it and the task truncates once instead; and with `spec/lib/rate_limiter/pg_store_spec.rb` among the candidate specs, later mutants load no examples, which is one reason the candidate specs are mapped per file rather than taken from the whole suite. The other is cost: with the whole suite as candidates, `lib/sync_mutation.rb` ran for over 25 minutes, because hundreds of route examples execute it. With its mapped specs, `lib/sync_mutation.rb` gives 1,060 mutants in about two minutes on one worker. Four workers were slower (3½ minutes), since each worker's start-up costs more than it saves. The survivors are mostly real gaps: a replayed duplicate's status, the savepoint around a mutation and its recorded outcome, and the client-ID and mutation-ID checks can all be changed without a test failing. With the verdict cache, an unchanged rerun takes 7 s.
- **Server-side properties.** The `SYNC-G-315` property over every type found two bugs on its first runs, each shrunk to one step: objects serialised with fields read from other rows (an event's `attendanceIds`, whether it may be deleted while it has expenses, a workspace's `memberIds`) weren't logged when those rows changed, so catch-up and live updates kept them stale until a reset (fixed by triggers that touch the derived object, migration 062); and id lists came out in a different order from equal sets (fixed by ordering them). It also showed that `users` has no trigger: its two writers touch the memberships by hand, and a third would go unlogged. 100 histories take about 2 s; the interleaved property's 50 take about 9 s, most of it in thread hand-offs.
- **Simulation.** The harness boots the real stores against the real backend in about 0.3 s, and a generated history of up to 25 steps, three restarts included, takes about 1.5 s: the default 15 runs take about 20 s, and 150 about four minutes. Its first runs found a real `SYNC-G-101` bug, shrunk to three steps (go offline, create a list, delete it): on restart, a queued delete re-marked its objects against later imports but left the copies the write-behind cache had restored, so the deleted list came back until the delete replayed (fixed in `commandQueue.initialize`). Two harness faults had to go first: a socket still connecting didn't count as in flight, so a restart looked quiet before its socket opened; and a crashed start's timers reconnected through its successor's transport, which hung runs until each start got its own device and pinia. Generated names showed the server strips them, which the model now does too.
- **Old-version fixtures.** Recording from `main` takes about a minute, most of it installing that checkout's dependencies, and the replay about 0.7 s per row shape. The first recording made an edit the old server refused too (an event with a start date and no end date): the current build reported it rather than dropping it, and the recorder now makes a valid one. Removing the protocol 2 translation of an emptied event description fails every replay, on exactly that edit.
- **End-to-end fixtures and the impairment profile.** `SYNC-S-001` found a bug in each project. Normally, an item added offline was lost in 2 of 5 runs when the app closed straight after: `useMutation` showed the change before the queue had stored its command, so it now shows it once stored (`onStored`). Impaired, 2 of 6 runs never got past loading: the app and the router each asked `/api/auth/me` on a first launch, and when the app's answer was lost it never started syncing while the router's showed the page; now they share one request, and an unreachable server is asked again with backoff until it answers. The first impaired runs lost 10 % of the app's own modules too, until the profile matched paths rather than `**/api/**`. The scenario takes about 3 s normally and 5 s impaired.
