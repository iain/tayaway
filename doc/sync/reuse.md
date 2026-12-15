# Sync Engine v2: reusing it in other applications

**Status:** a plan, not started. Written 2026-12-15, after the engine's launch work. Nothing here is needed for the launch, and nothing here has been decided beyond the order of work.

The engine is good enough that another application should be able to install it instead of redoing the work in [spec.md](spec.md). There are two ways to reuse it, and they share a first step:

- **A. Same stack:** a Ruby gem and an npm package, for a second Roda/Sequel/Postgres + Vue/Pinia application.
- **B. Other stacks:** the protocol written down well enough that a client or server in another language or framework can be built from the document alone, and proven correct by running the same tests.

Both need the engine separated from Tayaway first. That separation is the real cost, so do A first and let B grow out of it.

## What is engine and what is Tayaway today

Counted from the code on the Sync Engine v2 branch.

### Backend

| Engine (generic in intent) | Tayaway-specific |
|---|---|
| `Sync::ChangeLog`, `Cursor`, `Checksum`, `Prioritize`, `CompactChangeLog`, `ForceReset`, `RecordReports`, `ClientVersion` | Models, serializers, policies (`app/models`, `app/serializers`, `app/policies`) |
| `SyncMutation` (`lib/sync_mutation.rb`): mutation numbers, outcomes, replay, 503 on deadlock | `ObjectRegistry` entries: which tables are synced, their serializer, policy and merge groups |
| `SyncOverwrites`, `MergeRules` | `Sync::Pull`'s `authorize` and `snapshot`: they look up a `WorkspaceMembership` and call `WorkspaceSync` |
| `WebSocket::Listener`, `SyncPoker`, `PullDelivery`, `ConnectionManager` | The scope kinds `workspace:<uuid>` and `user:<id>`, and the lowercase-UUID pattern for the first |
| Tables `sync_scopes`, `sync_changes`, `sync_clients`, `sync_mutation_outcomes`, `sync_client_resets`, `sync_client_reports`, `sync_field_authors`, the trigger functions | The list of tracked tables and each one's scope kind (`%w[events event workspace]`, and so on, in migration 057), and the derived-touch rules in migration 058 |
| `ClientProtocol` (the version gate) | Auth, sessions, magic links, the admin site |

### Frontend

| Engine | Tayaway-specific |
|---|---|
| `commandQueue.ts`, `commandDb.ts`: queue, mutation numbers, rejections | The per-type stores (`events.ts`, `votes.ts`, and so on) and every component |
| `objectPool.ts`, `poolDb.ts`, `poolPersistence.ts`, `processPoolResponse.ts`: pool, merge, IndexedDB cache | The parent-to-child table in `objectPool.ts` (`event` has `datePoll`, `attendance`, `expense`, and so on) |
| `websocket.ts`, `startSync.ts`, `client.ts`: connection, pull, retry | `intents.ts` registrations (`datePoll.addDateRange`) |
| `tabCoordinator.ts`, `syncStatus.ts`, `syncReporter.ts`, `storageHealth.ts`, `accountSwitch.ts`, `checksum.ts`, `scope.ts` | Imports of `useWorkspaceStore` and `useNotificationsStore` from inside the engine's stores |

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
