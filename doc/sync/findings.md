# Sync Engine v2: findings

Things learned while building Sync Engine v2 that aren't obvious from the code, the [spec](spec.md) or the commit history: surprises, trade-offs and decisions made along the way. Newest workstream last.

## Queue and durability (workstream 1)

### Session expiry and user switches

- **Keeping the queue requires keeping the owner marker.** The session teardown runs `localStorage.clear()`, which also removed `tayaway_last_user_id`. With the queue kept but the marker gone, the next sign-in couldn't tell whose queue it was, so a different user would have replayed it under their own session. Teardown with `keepQueue` now puts the marker back.
- **Nobody can confirm discarding a previous account's queue.** `SYNC-G-106` wants the user told and asked before their changes are dropped. When the session expired and someone *else* signs in, the owner isn't there to ask. The new user is shown a count ("3 unsent changes from the account previously signed in on this device were discarded"): no content, so nothing private leaks, but the loss isn't silent (`SYNC-G-103`). Keeping the queue until the owner returns was the alternative, but it leaves their data readable on a shared device.
- **Session expiry still wipes the pool cache.** Only the queue survives. After signing in again the pool is fetched fresh and the queue replays on top of it. Queued optimistic changes are therefore invisible between the expiry and the replay, which is a few seconds at most.
- **Signing in now reads the queue from IndexedDB** (`commandQueue.initialize()`) rather than checking the in-memory count. After a reload on the login page the count was 0, so a kept queue would never have resumed.

### Sign-out

- **Sign-out flushes, then asks.** `logout()` drains the queue first and throws `UnsentChangesError` if anything is left; `useSignOut` asks with `window.confirm` and calls `logout({ discardUnsent: true })` on yes. This is the first `window.confirm` in the app; a styled dialog would fit better, but the behaviour (ask before discarding) was the point.
- **A drain already running makes the count pessimistic.** `processQueue()` returns at once when another drain is in progress, so sign-out can count commands that are about to be confirmed. The worst case is an unnecessary question, never a silent loss.

### Retryable answers

- **409 means two things.** `ServiceError` conflicts are real rejections, but the idempotency wrapper also answers 409 for "same key, still being processed". The in-flight case now carries `Retry-After: 1`, and the client treats *any* answer with `Retry-After` as "not yet". Telling the two apart by message text would have broken the first time someone reworded it.
- **Rack::Attack counts in epoch-aligned windows.** A throttle with `period: 60` resets at every whole minute, so `Retry-After` is `period - epoch_time % period`, not the full period. The throttled responder runs outside Roda, which is why it builds its own headers.
- **A queued command's 429 must not toast.** The API client toasts every error unless told not to. A queued replay that the server asked to retry stays queued, so a "Rate limit exceeded" toast would contradict what happens next. Requests with an idempotency key (the queue's) and a `Retry-After` are now quiet.
- **Jitter is "full jitter" with a floor:** anywhere between a small minimum and the current backoff (commands: 1 s to the backoff; reconnects: 0.5 s to the backoff). A server's `Retry-After` gets up to 1 s added, so clients told the same reset time don't return at the same instant.

### Undoable deletes

- **An undoable delete is now a held command.** It is written to the queue at once with `notBefore` set to the end of the undo window. Drains skip it until then, and a timer drains again when the window closes. Undo removes the row with `cancelHeld`, which refuses once the window has passed, since a drain may have sent it by then. A reload within the window now keeps the delete, where before the object came back.
- **Held commands can be overtaken.** A later command for the same resource is sent while the held one waits. For deletes this doesn't arise, because the object and its children are already gone locally, but it would matter if anything else ever used `hold`. Phase D's one-mutation-at-a-time ordering removes the question.

### Test suite

- **A spy on a faked `setTimeout` outlives the fake.** A test in `commandQueue.spec.ts` spied on `setTimeout` while fake timers were installed and then switched back to real timers. Any later `vi.restoreAllMocks()` put the fake clock's `setTimeout` back on `globalThis`, so later tests hung on `await new Promise((r) => setTimeout(r, 0))`. The known-gap tests at the end of the file had hidden this: a timeout counts as the expected failure. Restore spies before the fake timers they wrapped.
- **Expected-failure markers can hide the wrong failure.** The previous point is an example. When a known-gap test is fixed, check that it now passes for the right reason, not only that the marker is gone.

### Coverage report

- **One passing test marks a whole guarantee as covered.** `SYNC-G-103` and `SYNC-G-106` each have several parts. Once their first tagged tests passed, the report showed them as covered, although the server half of `SYNC-G-106` (refusing another user's client) doesn't exist yet. Until the report can tell parts apart, an unmet part needs its own known-gap test to keep the guarantee open.
