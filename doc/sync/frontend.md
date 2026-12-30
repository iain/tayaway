# Sync on the frontend

How the client works offline and catches up: changes go into a queue stored in IndexedDB, the object pool is cached for instant startup, and each reconnect pulls only what changed. [backend.md](backend.md) covers the other half, [spec.md](spec.md) what is promised, and [connectivity-guidelines.md](connectivity-guidelines.md) the rules for new code.

## Principles

- **Stored before shown.** A change is written to IndexedDB, then shown, then sent. Closing the app at any moment loses nothing the user saw (`SYNC-G-101`).
- **Optimistic.** The user never waits for the server to see their own change.
- **The server decides.** Its copy replaces the local one when strictly newer by `updatedAt`, which is the database's clock, never the device's. Pending changes are applied on top until the server confirms or refuses them.
- **The client makes the IDs.** `crypto.randomUUID()` lets it create objects, and refer to them, offline.
- **In order, one at a time.** Commands go out in the order they were made.

## A change, start to finish

1. A store calls `useMutation().create()`, `update()` or `destroy()`.
2. The command queue stores the command with what it needs to show, replay or undo the change, then shows it in the pool.
3. If nothing else is waiting, it is sent at once; otherwise it queues behind the rest. The caller gets `{ queued: false, data }` or `{ queued: true }`.
4. The response's objects are imported into the pool.
5. The change counts as confirmed once a sync message for each scope it touched includes it, not on the response alone (`SYNC-G-407`).

| Method    | Shown as                                     | Undone on refusal by        |
| --------- | -------------------------------------------- | --------------------------- |
| `create`  | A temporary object                           | Removing it                 |
| `update`  | A pending change on top of the server's copy | Dropping the pending change |
| `destroy` | The object and its children hidden           | Showing them all again      |
| `mutate`  | What the refs passed to `enqueue` say        | The same refs               |

A change is described once, as data (`OptimisticRef`, made by `stores/optimisticChanges.ts`). The queue shows and undoes it from that, so a store doesn't have to. A deletion hides and shows only the objects it recorded.

An object whose deletion waits stays in the pool and in the cache, and what the server sends of it merges as usual. Only `get`, `getAll` and `findBy` leave it out, so undoing the deletion is showing it again, and what the server deleted meanwhile stays gone. A start reads the queue before the cache, or the object would show until the queue starts. Once the server accepts the deletion, the object leaves the pool, and the cache before the command leaves the queue. Only a version newer than the one the user deleted stays, still hidden and with what belongs to it, as the server may have kept it (a cleared task that someone had reopened). When a sync message then includes the deletion and that version is still in the pool, it shows again.

Components read the pool as usual: `pool.get()` returns the server's copy with pending changes merged in.

## Command queue

`stores/commandQueue.ts`, `api/commandDb.ts`

**Its workspace.** A command is filed under the workspace of what it changes, whichever one the user is in. A change that shows nothing until the server answers has to pass its `workspaceId`. A change to only the user's own data goes under the current workspace. When a workspace loads from the cache, the queue shows the changes filed under it. An answer's objects go there too, unless the server names their scopes.

**Mutation numbers.** A command gets a number right before its first send and keeps it on every resend, so the server recognises a repeat however late it comes. Commands are never merged.

**When it drains.** When the WebSocket authenticates, when the browser comes online, after a retry delay, and when a held command's time is up. Not while the app starts (`beginStart()` until the end of `initialize()`), when it reads the cache and then the queue: a new change would overtake the stored ones, and a refused one couldn't be undone. What asks for it then makes it drain right after. A signed-out tab does drain, as it can still be the one that sends for the others.

**What an answer means:**

| Answer                                                                     | Then                                                                                                                                                      |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Success                                                                    | Remove the command; await confirmation                                                                                                                    |
| Network error, timeout, 429, 502, 503, 504, or anything with `Retry-After` | Keep it, stop draining, retry with backoff (5 s doubling to 60 s, with jitter, or as the server asks)                                                     |
| 401                                                                        | Keep everything and ask `/auth/me`: if the session ended, stop until the user signs in again; if the 401 was about an earlier session, retry with backoff |
| 426                                                                        | Keep everything; the app updates and reloads ([protocol-versioning.md](../protocol-versioning.md))                                                        |
| Any other 5xx                                                              | Keep it and try again after about 5, 10 and 20 s, counted in the stored command; then, or when signing out, treat it as any other error                   |
| Any other error                                                            | Undo the change and store the rejection with its reason; the user can retry or dismiss it                                                                 |

A delete answered 404 or 410 counts as a success: the object is gone.

An error page from something in between, such as a captive portal, counts as a network error, whatever its status: the server's own errors are JSON or carry an `X-Request-ID` (`wasAnsweredElsewhere` in `api/networkError.ts`). The exceptions are 400, 413, 414 and 431, which a proxy gives for the request itself, and 5xx other than 511.

**Undoable deletes** are stored at once but held while the undo toast shows.

**The user's own details** aren't all in the pool: `/auth/me` also has the IBAN, its holder's name and the time zone. `account` in `stores/auth.ts` is what the server last said, and `user` is that with the profile changes still in the queue on top, so a refused one is gone without anything having to undo it. An accepted one goes into `account`, in every tab (`onProfileChangeAccepted`). Every change to a profile also changes the user's members, so when their own one syncs with a newer version, the app asks `/auth/me` again: that is how a change made on another device arrives. It also asks again after starting from the cache without an answer, as the IBAN isn't cached, and when the answer to a change is older than the member it has, or than the one that loads after it, as the server repeats its first answer.

**Several tabs** share one queue. The tab holding a Web Lock does the sending; a BroadcastChannel tells the others the outcomes (`api/tabCoordinator.ts`). A tab that is starting applies those it hears once it has shown the queue, as the cache and queue it reads can be older.

**Changing accounts** concerns every tab, as they share the session and the storage. localStorage holds whose the storage is, and only signing in sets that. When it changes or is cleared, a tab still showing the previous user loads again (`api/accountWatch.ts`), and until then writes nothing to the cache and takes no changes. An expired session leaves it as it is, since the queue is kept, and tells the other tabs separately; a start that finds the session refused while the storage is still someone's clears their cached data, keeps the queue, and says on the login page that the session ended. Clearing the previous account's data happens under a Web Lock, so two tabs can't both do it (`api/accountSwitch.ts`).

**When the queue's database closes** under the page, because the browser closed it or a newer version in another tab needs to upgrade it, or it can't be opened, the app asks the user to reload (`api/storageClosed.ts`). A dialog does so over whatever is open (`QueueClosedDialog.vue`), as nothing the user does can be kept; it can be closed, to copy what they were typing. It doesn't open the database again itself: the browser may have emptied it, and the mutation numbers and unsent changes the page remembers would no longer match. Until then it doesn't sign out, as it can't tell what is unsent, and it leaves the sending to another tab. The app still connects, to show what others change. When the server refuses the session meanwhile, or the queue closes during a sign-out, the page starts again, as only that opens it. When a reload doesn't make the queue open, the dialog also offers to sign out, once the user agreed to lose what is unsent. That is an ordinary sign-out, without sending what is left first: clearing the storage replaces the queue's database when it can't be cleared. The page opens the new one without a reload, as signing out made it forget everything about the old one. Signing in as someone else clears it the same way, and says that unsent changes may be lost.

**When the pool cache closes**, the next use opens it again, without telling the user. The browser may have emptied it, or another tab replaced it, but the page adds changes only to its own copies, and a load that was halfway fails. When it can't be opened, the page goes on without it: everything in it is also at the server or in the queue. Until the next start nothing is stored then, so an offline start can show older data. A cache that can't be opened is kept at first, as it can fail just once. When a later start can't open it either, it is deleted and started anew. Signing out and a repair replace one they can't clear, unless another tab holds it.

**Signing out** sends what is left first, and asks before discarding anything unsent. An expired session keeps the queue for the same user. When clearing the storage was interrupted, the next start finishes it, unless someone signed in meanwhile (`finishClearing()`).

## Pool cache

`api/poolDb.ts`, `api/poolPersistence.ts`; IndexedDB database `tayaway-pool-cache`

| Store     | Contents                                                                            |
| --------- | ----------------------------------------------------------------------------------- |
| `objects` | Pool objects, per scope (the personal scope, or a workspace)                        |
| `meta`    | Per scope the pull cursor, the time of the last sync, and the id of the stored copy |

The cache holds only what the server sent. A change that waits to be sent is stored in the queue alone, with what is needed to show it, so the two can't disagree. A sent change stays in the queue until the server's answer is in the cache, so a crash in between can't lose sight of it. While the cache is slow or stuck, the queue waits for it once, for a second; what is sent after that can show its old value after a crash, until the next pull.

**Starting up** (`api/startSync.ts`): load the cache, start persisting, initialise the queue, then connect. Loading the cache first reads the queue, so cached objects show with the edits and deletions that wait in it, and adds the creations before the app shows. The order matters: the answers to what the queue sends change objects that have to be in the pool and end up in the cache, and the cursors must describe objects that are in the pool. The cache is shown however old it is; the server resets a cursor it can no longer serve. Loading gives up after 5 seconds, so a stuck IndexedDB can't keep the app from connecting.

**Writing.** Changes are buffered for 500 ms and written when the browser is idle, or at once when a workspace leaves memory. Writes happen one at a time, and each stores its objects and the cursor that describes them in one transaction. When a write fails, the stored cursor stays where it is until the scope is loaded from the cache again or stored whole, so the next start pulls what is missing. When a scope has to load whole again (a failed checksum, a repair), its stored cursor is emptied, in case the user leaves before the answer. Storing a scope whole, or the first part of its first load, gives the stored copy an id. The copy also has an owner, the one tab that adds its changes and cursor to it: the tab that stored it, or the last that loaded it from the cache. Tabs sync each at their own pace, so when two add to one copy, the slower one can put back what the other changed or deleted, under a cursor that says it is up to date. Emptying a cursor takes the id and the owner away.

**With several tabs**, a tab can find at a write that another tab owns the stored copy. It then adds nothing, except deletions the server accepted, as the queue forgets those. When the user is in that tab and it has caught up with the server, it stores everything it holds of the scope as a new copy, in the same turn. Otherwise it waits until it has the focus, or two tabs would do so in turn for every change. When nothing changed and the stored copy has the same cursor, it stays as it is. Nothing is stored in place of a first part of another tab, a copy that has to load again, or after a repair or sign-out there emptied the cache. When another tab replaces a copy while this one loads it, what was loaded is shown, without a cursor.

**Several workspaces** (`openInTurn` in `stores/websocket.ts`, `api/cachedScope.ts`). Memory holds every workspace of the user, and everything known of each copy, such as its cursor and whether it arrived whole, is in one record per scope (`stores/scopeStates.ts`). At a start the workspace that is showing loads first. The others follow one at a time, once the queue has started, and one the user goes to meanwhile jumps the line. Switching only changes what shows.

Each is loaded the same way. The queue first shows the changes again that wait to be sent, as the cache doesn't say which those were. Then it is loaded from the cache, objects and cursor both, and its first pull waits for that, so the cursor always describes the objects in memory. A reset from the server ends the load, as its state is newer, and a cache that doesn't answer within 5 seconds is skipped: the pull then asks for everything. A cached copy made under another role of the user is replaced by the server's answer, as the cursor says which role it was for (`SYNC-G-702`). A workspace the user is added to loads when their own data brings it; one they lose leaves memory and the cache together with its record, also when that happened while they were offline.

**Invalidating.** Bump `CACHE_VERSION` in `poolDb.ts` when the shape of a cached object changes; the comment above it logs every bump. It is the version of the database, so opening a newer one starts afresh and pulls everything again; the queue is a separate database and survives. An open tab with the older build loses its connection first, so it can't write to the new cache, and goes on without one. A tab from before builds did that keeps the cache, and the new one then goes on without after 10 seconds, until a reload. A build that finds a newer cache, after a rollback, goes on without one, and replaces it at its next start. A policy change needs no bump, with one exception ([authorization.md](../authorization.md#shipping-a-policy-change)).

## Connecting and pulling

`stores/websocket.ts`

After the server says `authenticated`, the client pulls each scope it follows (`user:<id>` and every workspace of the user, the one that is showing first) from its cursor. The answer holds the changes since, deletions included, and a new cursor; or `reset: true` with the whole scope when the cursor is missing, too old or no longer valid. A message that doesn't follow on from the client's cursor is dropped, and the scope pulled again. Details: [protocol-redesign.md](protocol-redesign.md), section 2.

- **Reconnecting:** after a random delay up to a backoff of 1 s doubling to 30 s; at once when the browser comes online or the user clicks the badge.
- **Noticing a dead connection:** a ping every 10 s while the tab is visible, and a reconnect if no answer comes within 5 s. Connecting and authenticating together get 15 s.
- **Missed messages:** the client also pulls after a quiet minute and when the tab becomes visible.

## Cascade deletes

When an object leaves the pool, `cascadeRemove` in `stores/objectPool.ts` removes what hangs off it, by `CASCADE_RULES`:

```
workspace ── guest
event ─┬─ datePoll ── dateRange ── vote
       ├─ attendance
       ├─ expense ── expenseParticipant
       ├─ settlement ── settlementTransfer
       └─ choreRoster ── chore ── choreAssignment
taskList ── taskItem ── taskAlert
```

This is so the user's own delete looks complete at once. Other clients don't depend on it: the change log records every cascaded deletion.

## Service worker

`vite.config.ts`, `registerSW.ts`, `api/autoUpdate.ts`, `public/push-sw.js`

Workbox precaches the built app, and every navigation is answered with the cached `index.html`, so the app opens without a network. The worker checks for a new version every hour and when the tab becomes visible. A new version is applied by itself at the first quiet moment (tab hidden, a page change, or 30 seconds idle); the sync status panel also offers it. `push-sw.js` handles push notifications.

## What the user sees

`layouts/AuthenticatedLayout.vue`, `stores/syncStatus.ts`, `components/sync/SyncStatusPanel.vue`

| When                              | Shown                                                                |
| --------------------------------- | -------------------------------------------------------------------- |
| A start with nothing to show yet  | Loading screen, with a time limit; once the app shows, it stays      |
| Cached data, not synced yet       | The app, from the cache                                              |
| Cached data over a day old        | A banner: "You've been offline for N days"                           |
| No working connection             | "Offline" badge; click to reconnect                                  |
| Changes waiting, stuck or refused | A pill at the bottom that says which and opens the sync status panel |

`syncStatus` is the one place screens ask about sync. The panel, also in the user menu as "Sync status", lists waiting and refused changes, reloads everything from the server and copies diagnostics.
