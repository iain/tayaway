# Sync Engine v2: reusing it in other applications

**Status:** a plan, not started. Written 2026-12-15, just before Sync Engine v2 launched. Nothing here has been decided beyond the order of work.

The engine is good enough that another application should be able to install it instead of redoing the work in [spec.md](spec.md). There are two ways to reuse it, and they share a first step:

- **A. Same stack:** a Ruby gem and an npm package, for a second Roda/Sequel/Postgres + Vue/Pinia application.
- **B. Other stacks:** the protocol written down well enough that a client or server in another language or framework can be built from the document alone, and proven correct by running the same tests.

Both need the engine separated from Tayaway first. That separation is the real cost, so do A first and let B grow out of it.

## What is engine and what is Tayaway today

Counted from the code when Sync Engine v2 launched.

### Backend

| Engine (generic in intent)                                                                                                                                               | Tayaway-specific                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Sync::ChangeLog`, `Cursor`, `Checksum`, `Prioritize`, `CompactChangeLog`, `ForceReset`, `RecordReports`, `ClientVersion`                                                | Models, serializers, policies (`app/models`, `app/serializers`, `app/policies`)                                                                                |
| `SyncMutation` (`lib/sync_mutation.rb`): mutation numbers, outcomes, replay, 503 on deadlock                                                                             | `ObjectRegistry` entries: which tables are synced, their serializer, policy and merge groups                                                                   |
| `SyncOverwrites`, `MergeRules`                                                                                                                                           | `Sync::Pull`'s `authorize` and `snapshot`: they look up a `WorkspaceMembership` and call `WorkspaceSync`                                                       |
| `WebSocket::Listener`, `SyncPoker`, `PullDelivery`, `ConnectionManager`                                                                                                  | The scope kinds `workspace:<uuid>` and `user:<id>`, and the lowercase-UUID pattern for the first                                                               |
| Tables `sync_scopes`, `sync_changes`, `sync_clients`, `sync_mutation_outcomes`, `sync_client_resets`, `sync_client_reports`, `sync_field_authors`, the trigger functions | The list of tracked tables and each one's scope kind (`%w[events event workspace]`, and so on, in migration 057), and the derived-touch rules in migration 058 |
| `ClientProtocol` (the version gate)                                                                                                                                      | Auth, sessions, magic links, the admin site                                                                                                                    |

### Frontend

| Engine                                                                                                                     | Tayaway-specific                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `commandQueue.ts`, `commandDb.ts`: queue, mutation numbers, rejections                                                     | The per-type stores (`events.ts`, `votes.ts`, and so on) and every component                              |
| `objectPool.ts`, `poolDb.ts`, `poolPersistence.ts`, `processPoolResponse.ts`: pool, merge, IndexedDB cache                 | The parent-to-child table in `objectPool.ts` (`event` has `datePoll`, `attendance`, `expense`, and so on) |
| `websocket.ts`, `startSync.ts`, `client.ts`: connection, pull, retry                                                       | `intents.ts` registrations (`datePoll.addDateRange`)                                                      |
| `tabCoordinator.ts`, `syncStatus.ts`, `syncReporter.ts`, `storageHealth.ts`, `accountSwitch.ts`, `checksum.ts`, `scope.ts` | Imports of `useWorkspaceStore` and `useNotificationsStore` from inside the engine's stores                |

## The seams to cut

These are where the engine reaches into Tayaway. Each one becomes a configuration point the host application supplies.

1. **Scope kinds and who may read one.** `Sync::Pull` assumes two kinds, workspace and user, and checks workspace membership. The host should provide `authorize(scope, user)` and `snapshot(scope, viewer)`, and register its scope kinds with a pattern for each.
2. **Which tables are synced, and into which scope.** Migration 057 hardcodes the list and the scope derivation in SQL (workspace rows log into their own scope, memberships into two). Ship the functions in the engine's migration, and give the host a helper, for example `sync_track_table :events, scope: :workspace`, that its own migration calls. The scope derivation needs to be a parameter, not a copy of Tayaway's rules.
3. **Object registry.** Turn `ObjectRegistry` into the engine's public registration API: model, wire type name, serializer, policy, audience, merge groups.
4. **Derived touches.** Migration 058 bumps parents when children change. That list is application knowledge; it needs the same helper treatment as the tracked tables.
5. **Frontend stores that import app stores.** `commandQueue`, `websocket`, `objectPool` and `client` import the workspace store, and `websocket` imports notifications. Replace each with a small interface the host passes in at startup: current scope, a notification sink, and a way to ask "which workspace is this object in".
6. **Relationships.** The child-type table in `objectPool.ts` becomes host-supplied data.
7. **Intents.** The registry mechanism in `intents.ts` is generic; its registrations are not. Move the registrations to the host and keep `register` and `applyIntent` in the engine.
8. **Auth and session.** The engine takes a user id and a client id and nothing else. Login, passkeys and invites stay in the host. The account-switch rules (`SYNC-G-601`) stay in the engine, since they protect the queue.
9. **Protocol version.** `PROTOCOL_VERSION` and `MIN_SUPPORTED_VERSION` are per product; the engine should read them from configuration, not define them.

## A. Same stack: gem and npm package

**Packaging.** Extract in place first, as a `packages/` directory in this repository that Tayaway consumes through its normal build. Only publish after a second application has used it. Publishing early freezes an interface nobody has tested.

**What the host application provides** (the integration contract, to be written as the package's README):

- a Postgres database with the engine's migration applied;
- calls to the table-tracking helper for each synced table;
- registry entries for each type;
- `authorize` and `snapshot` for each scope kind;
- on the client, the startup call that passes the interfaces from seam 5, the relationship table and the intents.

**The test assets travel with it.** The spec ids, the tagged tests, the property tests, the devices simulator (`mise run '//frontend:sim'`) and `sync:coverage` are what make the engine trustworthy. A host should be able to run the engine's own suite against its configuration. The simulator takes its objects from the host's registry, so it needs a type-agnostic mode before this works.

**Done when:** a second small application (a plain task list is enough) syncs using only the two packages and its own registry, and passes the engine's simulator and property tests. Tayaway then consumes the packages the same way.

## B. Other stacks: the protocol as a specification

Everything in A is a prerequisite, because the interface between engine and host is also what another implementation must provide. On top of it:

1. **A normative wire specification.** [spec.md](spec.md) says what must hold and [protocol-redesign.md](protocol-redesign.md) says why; neither says what to send. The new document covers the pull request and response, the mutation envelope, outcomes and rejections, resets and epochs, the split first load, force-reset and the version gate, with an example for each message.
2. **Schemas.** JSON Schema for the pool format, the HTTP bodies and the WebSocket frames, generated from the Ruby side or checked against it, so they can't drift.
3. **The details that are implicit now.** Each of these has already caused a bug in this project, so write every one down:
   - timestamps are compared at microsecond precision as strings, with the fraction padded to six digits;
   - scope ids use lowercase UUIDs, and a scope not written as the log names it is refused;
   - the checksum algorithm and how it canonicalises the data;
   - the cursor is opaque, and a client must never parse it;
   - which statuses mean retry (503 with `Retry-After`) and which are final, including 404 against 410 for an unknown or retired client.
4. **Conformance tests that don't depend on a language.** Golden transcripts: scripted request and response sequences, each tagged with the `SYNC-G` or `SYNC-S` id it proves. Run one way against a server under test, and the other way against a client under test with a scripted server. The `protocol-2.json` upgrade fixture and the simulator's history format are early versions of this.
5. **Platform adapters for a client.** The client core is a state machine; storage (IndexedDB here), single-sender locking (Web Locks, [SYNC-G-901](spec.md)) and transport are adapters. Another platform provides its own and documents how it meets the same guarantees. Before a second client exists, split `commandQueue.ts` so that its logic can run without Pinia or IndexedDB.
6. **Compatibility rules.** Reuse [protocol-versioning.md](../protocol-versioning.md): additive changes only, and anything breaking behind the version gate. A second implementation needs to know which version it speaks, so the specification carries its own version number.

**Done when:** an implementation in another language passes the golden transcripts without reading the Ruby or TypeScript code.

## Architecture follow-ups

From a layering and types review of the Sync Engine v2 branch (2026-12-15). None of it blocks the launch: it works, is tested and is stable on the wire, and a refactor of this size on the eve of the deploy would risk more than it gains. They also overlap with the seams above, so most of the work is the same work.

**Layering**

- **`lib/` holds two sync services.** `lib/sync_mutation.rb` and `lib/sync_overwrites.rb` read and write `sync_clients`, `sync_mutation_outcomes`, `sync_changes` and `users`, and use `ClientProtocol` and `ObjectRegistry`, so they belong under `app/services/sync/`. Split `SyncMutation` while moving it: an HTTP adapter that parses headers and builds the Rack answer, and a service that locks the client, stores and replays outcomes, and logs timing.
- **The sync tables have no models.** `Pull`, `ForceReset`, `ChangeLog`, `ClientVersion` and `RecordReports` call `DB[:sync_scopes]` and `DB[:sync_changes]` directly, so the sync schema is spread over about a dozen files. Small immutable models for scope, client and mutation outcome would put the SQL in one place, which the extraction needs anyway.
- **The big frontend stores do several jobs.** `commandQueue.ts` (about 1,450 lines), `objectPool.ts` (about 1,250) and `websocket.ts` (about 1,100) each mix state logic, persistence, transport and reporting. Split each into a pure core, adapters (IndexedDB, tabs, network) and a thin Pinia wrapper. Start with the command queue: its property tests make it the safest to move.
- **`api/` and `stores/` import each other.** `accountSwitch`, `poolPersistence`, `processPoolResponse` and `startSync` import stores, and stores import `api/`. `objectPool` and `workspace` import each other, a real cycle. `syncEvents` already breaks the websocket-to-queue cycle; use the same pattern. Sort `api/` into pure clients, persistence and orchestration.

**Types and primitives**

- **Typed sync messages on the backend.** `Pull`, `Prioritize`, `PullDelivery` and `SyncPoker` pass symbol-keyed hashes and `merge`, `except` and `fetch` on them, so a misspelt key fails silently on the wire. Use `Data.define` for the pull answer, as `Cursor::Fields` already does, and a request object for `Pull.call`, which takes six loose arguments and builds a `requester` hash.
- **Validated incoming messages on the frontend.** `objectPool.ts` has 17 `as` casts, `websocket.ts` 7 and `commandQueue.ts` 3. Parse websocket frames and pull responses against a schema at the boundary. It is the same schema the wire specification above needs, so write it once.
- **Branded identifiers.** `Scope` is branded on the client, but its boundary types fall back to `string` (`SyncApplied.scope`, the websocket frames, `poolDb`'s cursor). `clientId`, `mutationId`, the cursor, `workspaceId` and `user_id` are bare strings and numbers that can be swapped without the compiler noticing. On the backend, `Sync::Scope` only builds and reads plain strings. `StoredCommand.workspaceId?: string | null` has three states (absent, null, set) where two would do.
- **Domain knowledge copied by hand.** The parent-to-child table in `objectPool.ts`, the merge groups, the permissions in `usePermission.ts` and the derived-touch rules in migration 058 each repeat what a backend policy or registry entry already says. Generate them from the registry, or test that they agree.

**Order**

1. Typed pull messages and the request object (small, mechanical, covered by the backend suite).
2. Validated incoming messages on the frontend, together with the wire schemas.
3. Move `SyncMutation` and `SyncOverwrites` out of `lib/`, and split the HTTP adapter.
4. Split the three stores, together with the packaging work in part A.
5. Branded identifiers and the sync models, once the shapes above have settled.

## Order of work

1. Cut seams 1 to 9 inside this repository, keeping every existing test green. This is a refactor, so the outcome is unchanged behaviour.
2. Move the engine into `packages/` and make Tayaway consume it.
3. Build the small second application, and fix whatever it shows the engine assumed.
4. Write the wire specification and the schemas from the now-clean interface; add golden transcripts.
5. Only then publish, and only then try a second language.

## Open questions

- **Is the scope model general enough?** Two kinds (a shared workspace, a personal list) fit Tayaway. A host with nested or overlapping scopes may need more. Decide after the second application.
- **How much of the SQL is engine?** If the derived-touch rules and scope derivation can't be expressed as helper parameters, the engine ships the mechanism and the host owns a migration written by hand.
- **Merge rules and intents.** Both carry application meaning (field groups, named intents). They stay host-supplied, but the engine's guarantees (`SYNC-G-404`, `SYNC-G-405`) put requirements on them (pure, deterministic, never renamed); the host's README needs to state those.
- **Who maintains it.** A second consumer means the engine's API is no longer free to change. Settle the support promise before publishing.
