# Documentation

Start here to find a doc. Each one is listed once, by the question it answers.

At the root of the repo: [README](../README.md) (what Tayaway is, architecture in short), [GETTING_STARTED](../GETTING_STARTED.md) (local setup), [CLAUDE.md](../CLAUDE.md) (conventions, for people and agents alike), [PRODUCT](../PRODUCT.md) (who it's for, and what it refuses to be) and [DESIGN](../DESIGN.md) (the design system; tools read its companion `.impeccable/design.json`).

## Before you change…

| …this                                       | Read                                                                                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| The database schema                         | [database-migrations.md](database-migrations.md): old code keeps running while a migration does                  |
| An endpoint or payload clients use          | [protocol-versioning.md](protocol-versioning.md): installed clients run old bundles for days                     |
| Who may do what                             | [authorization.md](authorization.md): policies, and how the interface reads them                                 |
| Anything that fetches, stores or waits      | [sync/connectivity-guidelines.md](sync/connectivity-guidelines.md): do's and don'ts for slow and absent networks |
| A synced type, or a service that writes one | [sync/backend.md](sync/backend.md): includes the checklist for adding a type                                     |

## How the system works

- [falcon-architecture.md](falcon-architecture.md): the backend process: fibers, jobs, the connection budget, deploys.
- [user-data-encryption.md](user-data-encryption.md): which personal data is encrypted, with which key, and how to move off `APP_SECRET`.
- [admin.md](admin.md): the operator-only admin site: security layers, CSP reports, VPN access, setup.

## Sync

How it works now:

- [sync/backend.md](sync/backend.md): change log, pokes and pulls.
- [sync/frontend.md](sync/frontend.md): object pool, command queue, local cache, reconnecting, service worker.
- [sync/connectivity-guidelines.md](sync/connectivity-guidelines.md): the rules that follow from it.

What it promises, and the proof:

- [sync/spec.md](sync/spec.md): every guarantee and scenario, with the `SYNC-…` IDs that tests and comments cite, and what counts as covered.
- [sync/inventory.md](sync/inventory.md): the evidence per ID, read by `mise run sync:coverage`, and what is open on purpose.
- [sync/test-framework.md](sync/test-framework.md): mutation testing, simulation, properties, and the impaired network profile.

Why it is this way:

- [sync/protocol-redesign.md](sync/protocol-redesign.md): the design of cursors, mutation numbers, confirmation and replay.
- [sync/decisions.md](sync/decisions.md): later choices, with the alternatives turned down.
- [sync/findings.md](sync/findings.md): surprises and bugs found while building it.
- [sync/prior-art.md](sync/prior-art.md): how other sync engines do it.

Not started: [sync/reuse.md](sync/reuse.md), a plan for using the engine in other applications.

## Features

- [attendances.md](attendances.md): members, guests and days: who is at an event, and who pays for them.
- [tasks/scope.md](tasks/scope.md): what task lists do, what comes later, and what never will.
- [tasks/task-sheet-and-planned.md](tasks/task-sheet-and-planned.md): the design of the task sheet and the Planned view.
- [tasks/prior-art.md](tasks/prior-art.md): research on Microsoft To Do and its alternatives.
- [workspaces/across-workspaces.md](workspaces/across-workspaces.md): the plan for dropping the current workspace, and how far it is.

## Keeping this useful

- Docs say how things are, or why. Plans, runbooks and progress logs go once the work has shipped: move what still matters into the doc it belongs to and delete the rest, since git keeps it.
- A doc about work that isn't finished says so at the top, with what is done.
- Add new docs to this index. Code comments cite docs by path, so when you move one, run `git grep` for its old path.
*  badly    formatted
