# Connectivity & Offline Guidelines

Rules for writing code that stays responsive on slow, flaky, or offline connections. Every developer and AI agent working on this codebase must follow these guidelines.

See [frontend.md](frontend.md) for how the offline system works. This document covers **what to do and what to avoid**.

## Core Principle

**The app must never feel stuck.** A user on a 2G connection opening the PWA from their homescreen should see their data within 1 second and be able to interact immediately. Network requests happen in the background — they never block rendering or interaction.

## Rules

### 1. Never Block Rendering on a Network Request

The router, layout, and page components must render from cache before any network call completes. Auth checks, data fetches, and WebSocket connections all happen in the background.

**Do:**

- Render from IndexedDB cache immediately on startup
- Show cached data with a subtle sync indicator
- Run auth verification in the background; redirect only on confirmed failure

**Don't:**

- `await fetch()` in `router.beforeEach` without a cached fallback
- Show a loading spinner while waiting for a network response when cached data exists
- Block component mounting on an API call

### 2. Every Fetch Must Have a Timeout

All HTTP requests must have a timeout. The API client (`api/client.ts`) gives every request 15 seconds, so going through it is enough. The session check (`/api/auth/me`) and the WebSocket ticket bypass it and use 5 seconds. The session check waits longer before each retry, and the browser coming online or the socket connecting ends that wait (`api/connectionWait.ts`). It doesn't end a request that is still waiting for its answer, and there is no socket before someone is signed in.

**Do:** use `api` or `rawApi`, or for a bare `fetch()`:

```typescript
const response = await fetch(url, { signal: AbortSignal.timeout(5_000) })
```

**Don't:**

- Call `fetch()` without a signal
- Assume the network will respond in a reasonable time

### 3. Yield to the Event Loop in Loops

Any loop that processes more than ~50 items or makes sequential async calls must yield to the browser between iterations. Without yielding, scrolls, clicks, and animations freeze.

**Do:**

```typescript
for (const item of items) {
  await processItem(item)
  // Yield to browser between iterations
  await new Promise((r) => setTimeout(r, 0))
}
```

**Don't:**

- `for (const cmd of commands) { await execute(cmd) }` without yielding
- Break one sync message's objects into chunks across tasks: the app would show part of a server transaction (SYNC-G-307). Large loads come as several messages instead (the first load's parts)
- Write to the pool in a loop outside `change` in `stores/objectPool.ts`: every write then updates the page on its own

### 4. Batch Reactivity Updates

Computed values over the pool depend on a version per object type. That version must go up once per logical operation, not once per object.

**Do:**

- Wrap the writes of one operation in `change`. The writes record their types, and each type gets one new version when the outermost `change` ends, also after an error
- Call `markChanged` in any new function that writes to one of the pool's maps itself

**Don't:**

- Trigger reactivity for types that didn't change
- Let cascade deletes trigger per-object reactivity updates

### 5. Keep IndexedDB Off the Critical Path

Writes to the pool cache are for the next start, not for rendering. Never block user interaction on them.

The command queue is the deliberate exception: a change is shown only once its command is stored, so nothing the user saw can be lost (`SYNC-G-101`).

**Do:**

- Fire-and-forget for pool persistence writes (log errors, don't await)
- Use `requestIdleCallback` for non-urgent persistence
- Load cache meta (workspace ID, version) first, then stream objects progressively

**Don't:**

- `await poolDb.writeObjects(writes)` on the main interaction path
- Block `importObjects()` on a persistence flush
- Read all 5000 cached objects in one synchronous IndexedDB transaction on startup

### 6. WebSocket State Machine Must Be Bulletproof

The WebSocket connection state (`disconnected` → `connecting` → `authenticated`) must never get stuck. Every error path must reset state to `disconnected` so reconnection can proceed.

**Do:**

- Set `state.value = 'disconnected'` in every `catch` block and `finally` block
- Guard against concurrent connection attempts (check state before starting)
- Show the connection badge immediately when state leaves `authenticated`

**Don't:**

- Leave state at `connecting` after an error
- Assume `getWebSocketUrl()` will always resolve — it can timeout
- Assume an opened socket will be authenticated or closed — the server's answer can get lost
- Silently swallow connection failures — at minimum log them

### 7. Degrade Gracefully, Don't Fail Silently

When something goes wrong on a slow connection, the user must know. Silent failures are worse than visible errors.

**Do:**

- Show the "Offline" badge when the socket is down
- Report a queued command that fails permanently, and keep it listed until the user retries or dismisses it
- Log connection failures to console with context (attempt count, close code, error message)

**Don't:**

- Swallow errors with empty `catch {}`
- Let a timeout pass without updating UI state
- Assume the user will notice that sync stopped working

### 8. Mutations Go Through the Command Queue

All domain object mutations must use `useMutation` and the command queue. This ensures offline queueing, optimistic UI, and automatic retry on reconnect.

**Do:**

- `useMutation().create()` / `.update()` / `.destroy()` for all CRUD
- Generate client-side UUIDs for new objects
- Handle the `{ queued: true }` result (the change will be sent later)

**Don't:**

- Call `rawApi.post()` from a store for domain mutations
- Assume the server will respond — always handle the queued case
- Skip optimistic updates ("it'll be fast enough") — it won't be on 2G

### 9. Test on Throttled Connections

Chrome DevTools Network Throttling is the minimum. Test these scenarios:

- **Slow 3G** (400ms RTT, 400kbps): App cold start, creating an event, switching workspaces
- **Offline → Online**: Queue 5 mutations offline, come back online, verify they all apply
- **Flaky** (50% packet loss): Open WebSocket, verify reconnection works repeatedly. The `impaired` Playwright project runs the sync scenarios with delays, losses and stalls ([test-framework.md](test-framework.md))
- **PWA homescreen launch** on Slow 3G: Time from tap to interactive content

If the app freezes for more than 200ms or shows a spinner for more than 1 second when cached data exists, something is wrong.

### 10. Edit Through `useEditor`

While a form is open, someone else can change what it edits, and a save can take long enough for the user to go on with something else. `composables/useEditor.ts` handles both for a form that edits an existing object.

**Do:**

- `useEditor({ values, save })`, and bind the inputs to its `draft`
- Pass on both `changes` and `seen` to a store that takes them, so whoever's value is replaced is told (`SYNC-G-408`)
- Put fields that only make sense together in one of its `groups`, such as a place and its coordinates
- Set `isSearch` for a field that is picked by searching, such as a place or time zone
- Show its `error` with `EditorError`
- Close it and say so when what it edits is removed, if the form would otherwise stay open

**Don't:**

- Copy an object's values into refs of the form's own: they don't follow a change made elsewhere, and saving can put the old value back

Older forms still do this by hand. Move one over when you change it.

A form that creates something has nothing to follow, but a save can still take long. Use `composables/useSubmit.ts` there: it saves once, keeps the form with an error when it's refused, and doesn't move a user who has gone somewhere else. A store only creates. Going to what was made is up to the form.

## Quick Reference

| Operation                              | Timeout                                      | Yield?                  | Cache?                                                       |
| -------------------------------------- | -------------------------------------------- | ----------------------- | ------------------------------------------------------------ |
| `/api/auth/me` at start                | 5s; it retries with twice as long, up to 30s | N/A                     | The signed-in user is cached and rechecked in the background |
| `/auth/ws-ticket`                      | 5s                                           | N/A                     | No                                                           |
| `/api/auth/me` after a profile change  | 5s; it retries with twice as long, up to 30s | N/A                     | The signed-in user is cached                                 |
| WebSocket handshake and authentication | 15s, then retry with backoff                 | N/A                     | No                                                           |
| Regular API reads                      | 15s                                          | N/A                     | Object pool                                                  |
| API mutations                          | 15s                                          | N/A                     | Command queue                                                |
| Command queue flush                    | 15s per cmd                                  | Yes, between commands   | N/A                                                          |
| `importObjects()`                      | N/A                                          | One message in one step | Debounced persistence                                        |
| `replaceScope()`                       | N/A                                          | One message in one step | Atomic persistence                                           |
| `cascadeRemove()`                      | N/A                                          | In one step             | Debounced persistence                                        |
| IndexedDB writes                       | N/A                                          | `requestIdleCallback`   | N/A                                                          |
| IndexedDB reads (startup)              | N/A                                          | Progressive load        | N/A                                                          |
