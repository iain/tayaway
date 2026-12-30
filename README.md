# Tayaway

A real-time collaborative app for planning events and sharing task lists. Propose dates and vote on them, track expenses, divide chores, and keep lists together, all synced live across devices and usable offline.

## Features

- **Passwordless login** — Login links by email, or passkeys, with session management
- **Workspaces** — Organize events by team or group; invite members by email with role-based access (owner/admin/member); each workspace uses events, tasks, or both
- **Date polls** — Create polls with multiple date range options, set deadlines, and resolve a winner
- **Live voting** — Vote yes/no/preferably not on each proposed date, with instant results
- **RSVPs** — Say which days you're coming once event dates are set, and bring named guests
- **Expense tracking** — Log event expenses and split costs by nights attended
- **Chore rosters** — Assign daily chores fairly with pinning and autofill
- **Task lists** — Shared lists with due dates, repeats, personal reminders, assignees and notes, a Planned view, drag-and-drop reordering and vim-style keyboard navigation
- **Settlements** — Calculate minimal transfers to settle up; EPC QR codes for easy payment
- **ICS export** — Download `.ics` calendar files for events
- **Command palette** — Cmd+K to search, navigate, and take actions
- **Real-time sync** — All changes broadcast instantly via WebSockets + PostgreSQL LISTEN/NOTIFY
- **Offline support** — IndexedDB-backed command queue replays mutations on reconnect; pool cache for instant startup
- **PWA** — Installable progressive web app with service worker caching and auto-update detection
- **Dark mode** — System-aware light/dark theme with manual toggle
- **Dashboard** — Polls needing attention, events needing RSVP, and currently happening events at a glance

## Tech Stack

| Layer     | Technologies                                           |
| --------- | ------------------------------------------------------ |
| Frontend  | Vue 3.5, TypeScript 6, Vite 8, Tailwind CSS 4, Pinia 4 |
| Backend   | Ruby 4, Roda 3, Sequel 5                               |
| Database  | PostgreSQL 18 (LISTEN/NOTIFY for real-time)            |
| WebSocket | roda-websockets, Falcon                                |
| Testing   | Vitest (frontend), RSpec (backend), Playwright (e2e)   |
| Deploy    | podman + Quadlet, Caddy, systemd                       |
| Tooling   | mise, aube, ESLint, RuboCop, Prettier                  |

## Getting Started

See [`GETTING_STARTED.md`](GETTING_STARTED.md) for local setup instructions, and [`doc/README.md`](doc/README.md) for all other documentation.

## Architecture

```
tayaway/
├── frontend/              Vue 3 SPA (aube workspace)
│   └── src/
│       ├── api/           Fetch-based HTTP client + IndexedDB persistence
│       ├── pages/         Route components (Home, Events, Tasks, Profile, Members, ...)
│       ├── layouts/       AuthenticatedLayout (navbar, connection badge, command palette)
│       ├── components/    Reusable UI (events/, calendar/, votes/, tasks/, expenses/, form/)
│       ├── composables/   Shared logic (useHydratedEvent, useCalendar, useMutation, useDarkMode)
│       ├── stores/        Pinia stores (objectPool, websocket, commandQueue, auth, ...)
│       └── types/         TypeScript type definitions and object pool registry
│
├── backend/               Ruby API server
│   ├── admin/             Operator-only admin site (its own Roda app)
│   └── app/
│       ├── routes/        Roda hash_routes (auth, events, expenses, task_lists, members, ...)
│       ├── models/        Immutable plain Ruby classes (Data.define) with factory class methods
│       ├── services/      Business logic with Result monad pattern
│       ├── policies/      Policy classes — the source of truth for permissions
│       ├── serializers/   PoolSerializer + PermissionAttacher
│       └── websocket/     Listener, ConnectionManager, MessageHandler
│
├── e2e/                   Playwright end-to-end tests
├── containers/            Container images and Caddy config
├── scripts/               Repo-level scripts (sync coverage report)
└── doc/                   Documentation; start at doc/README.md
```

### Real-Time Sync

The app uses a normalized **object pool** pattern for state management:

1. Backend services mutate the database; triggers write every change to a per-scope change log at commit
2. PostgreSQL `NOTIFY` wakes a per-worker `Listener` fiber on the Falcon reactor
3. The listener pulls the new changes for each connected client that follows that scope, from the client's cursor
4. Clients merge the changes into their local object pool (newer timestamp wins)
5. Vue reactivity re-renders affected components automatically
6. On reconnect, a client pulls from its stored cursor and gets only what it missed

### Data Model

```
Workspace
  ├── Event
  │     ├── DatePoll (open → expired → resolved)
  │     │     └── DateRange
  │     │           └── Vote (yes / no / preferably_not)
  │     ├── Attendance (a member or guest: pending / going / declined + days)
  │     ├── Expense → ExpenseParticipant
  │     ├── Settlement → SettlementTransfer
  │     └── ChoreRoster → Chore → ChoreAssignment
  ├── Guest (someone's plus-one, kept across events)
  └── TaskList
        └── TaskItem
              └── TaskAlert (one person's reminder)
```

Users belong to workspaces through memberships (owner/admin/member roles). All domain data is workspace-scoped.

### Deployment

Production runs as podman Quadlet containers supervised by systemd on a single OVH VPS: Falcon (`web`), PostgreSQL (`db`), a Caddy container with the built frontend (`static`), and a stock Caddy `edge` in front that terminates TLS and routes requests to them. Images are built by CI and tagged by git SHA; the box pulls and self-deploys the `main` tag with a health gate and auto-rollback. The deployment recipe — OpenTofu for cloud state, Quadlet units, provisioning, and the cutover runbook — lives in a private infra repo, not here (this repo's job ends at publishing an image).
