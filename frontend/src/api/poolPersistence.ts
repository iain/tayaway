import {
  useObjectPoolStore,
  onPoolChange,
  offPoolChange,
} from '@/stores/objectPool'
import { useAuthStore } from '@/stores/auth'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import * as poolDb from '@/api/poolDb'
import { writeInOrder } from '@/api/cacheWrites'
import { Scope } from '@/api/scope'
import { watchForSessionChange } from '@/api/signIns'
import { storageOwner } from '@/api/storageOwner'
import {
  onCursorDropped,
  onSyncApplied,
  type SyncApplied,
} from '@/api/syncEvents'
import { startReadingCache } from '@/api/cachedScope'
import { getPendingCommands, type StoredCommand } from '@/api/commandDb'
import {
  optimisticRefs,
  showCreationsOf,
  showOnCachedObjects,
} from '@/stores/optimisticChanges'
import type { PoolChange } from '@/stores/objectPool'
import type { PoolObject } from '@/types/pool'
import { withinLimit } from '@/utils/withinLimit'

const QUEUE_READ_LIMIT_MS = 1_000
const CATCH_UP_LIMIT_MS = 10_000
const JOIN_INTERVAL_MS = 60_000

type PutWrite = Extract<poolDb.ObjectWrite, { kind: 'put' }>

let flushTimer: ReturnType<typeof setTimeout> | undefined
let pendingWrites: poolDb.ObjectWrite[] = []
// Scopes that synced since the last flush, whether that brought objects or not
const syncedScopes = new Set<Scope>()
// Scopes a write failed for. What is stored of them misses changes, so their
// stored cursor stays where it was: from there, the next load of the cache
// gets those changes from the server again.
const scopesBehind = new Set<Scope>()
// When this page last tried to join another tab's copy of a scope
const joinedAt = new Map<Scope, number>()
let timesStopped = 0
let stopListening: (() => void) | null = null
// Whose data this page writes
let writingFor: string | null = null

// Tabs share the storage. Once another tab signed out or signed someone else
// in, it isn't this page's any more (SYNC-G-106); accountWatch.ts starts the
// page again.
function storageIsOurs(): boolean {
  return storageOwner() === writingFor
}

// Drops the work when its turn comes after persisting stopped, or after the
// storage became another user's
function inOrder(work: () => Promise<void>): void {
  const askedIn = timesStopped
  writeInOrder(async () => {
    // Opening it can take long enough for the storage to change hands
    await poolDb.cacheTried()
    if (askedIn === timesStopped && storageIsOurs()) {
      await work()
    }
  })
}

// The sync state is that of the buffered objects now: a message applied
// while they are written moves the cursor, but its objects wait for the
// next flush
function flushWrites(): void {
  const writes = pendingWrites
  const scopes = new Set([
    ...syncedScopes,
    ...writes.map((write) => write.scope),
  ])
  const syncStates = [...scopes].map(syncStateOf)
  pendingWrites = []
  syncedScopes.clear()
  if (scopes.size > 0) {
    inOrder(() => write(writes, syncStates))
  }
}

async function write(
  writes: poolDb.ObjectWrite[],
  syncStates: poolDb.SyncState[]
): Promise<void> {
  try {
    const copiesOfOthers = await poolDb.writeObjects(
      writes,
      syncStates.filter(({ scope }) => !scopesBehind.has(scope))
    )
    copiesOfOthers.filter(mayJoin).forEach((scope) => void joinCopy(scope))
  } catch (e) {
    for (const { scope } of writes) {
      scopesBehind.add(scope)
    }
    // Stryker disable next-line StringLiteral: logging only
    console.warn('Failed to persist pool objects to IndexedDB', e)
  }
}

// Each time costs a pull and stores the scope whole. Another tab can replace
// or change the copy again and again.
function mayJoin(scope: Scope): boolean {
  const lastAt = joinedAt.get(scope)
  return lastAt === undefined || Date.now() - lastAt >= JOIN_INTERVAL_MS
}

// Another tab loaded the scope whole as well, and its copy is the one that is
// stored. Nothing says which of the two is newer, until this page has caught
// up with the server: then it holds all that is stored, and stores the rest.
async function joinCopy(scope: Scope): Promise<void> {
  joinedAt.set(scope, Date.now())
  const askedIn = timesStopped
  try {
    const copy = await poolDb.storedCopy(scope)
    const hasCaughtUp = await withinLimit(
      useWebSocketStore().catchUp(scope),
      CATCH_UP_LIMIT_MS,
      false
    )
    if (hasCaughtUp && askedIn === timesStopped) {
      inOrder(() => storeInCopy(copy, scope))
    }
  } catch (e) {
    // Stryker disable next-line StringLiteral,CallExpression: logging only
    console.warn('Failed to read which copy of a scope is stored', e)
  }
}

async function storeInCopy(
  copy: poolDb.StoredCopy,
  scope: Scope
): Promise<void> {
  const syncState = syncStateOf(scope)
  // None when the user left the workspace, or it has to load whole
  if (syncState.cursor !== undefined) {
    try {
      const objects = useObjectPoolStore().serverObjectsIn(scope)
      await poolDb.joinCopy(copy, objects, syncState)
      scopesBehind.delete(scope)
    } catch (e) {
      // Stryker disable next-line StringLiteral: logging only
      console.warn("Failed to join another tab's copy of a scope", e)
    }
  }
}

// Defers a write to an idle period so IndexedDB I/O doesn't compete with
// user interactions. Safari has no requestIdleCallback.
function whenIdle(callback: () => void): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(callback, { timeout: 2000 })
  } else {
    setTimeout(callback, 0)
  }
}

function scheduleFlush(): void {
  // Stryker disable next-line ConditionalExpression: one timer however many changes; another would find the buffer empty
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = undefined
    whenIdle(flushWrites)
  }, 500)
}

function syncStateOf(scope: Scope): poolDb.SyncState {
  return {
    scope,
    syncedAt: syncedAtFor(scope),
    cursor: useWebSocketStore().getCursor(scope),
  }
}

function syncedAtFor(scope: Scope): string | undefined {
  const wsId = Scope.workspaceId(scope)
  // Stryker disable next-line ConditionalExpression: the socket store only gives the sync time of a workspace
  if (wsId) {
    return useWebSocketStore().getSyncedAt(wsId)
  }
  return undefined
}

// None when a stuck queue doesn't answer: the cache shows without it too, and
// what the user changed doesn't until the queue starts
function queuedCommands(): Promise<StoredCommand[]> {
  return withinLimit(
    getPendingCommands().catch(() => []),
    QUEUE_READ_LIMIT_MS,
    []
  )
}

async function loadFromCache(): Promise<void> {
  const sessionChangedSince = watchForSessionChange()
  const reading = startReadingCache()
  try {
    const cache = await reading.begin()

    const pool = useObjectPoolStore()
    const wsStore = useWebSocketStore()
    // The server's data is newer, or the cache isn't the current user's
    const cacheIsOvertaken = () => wsStore.hasSynced || sessionChangedSince()

    // Before the objects, so that they don't show for a moment as they were
    // before a change that waits to be sent
    const commands = await queuedCommands()
    if (sessionChangedSince()) return
    commands
      .flatMap(({ optimistic }) => optimisticRefs(optimistic))
      .forEach(showOnCachedObjects)

    // Whether a link's workspace is cached shows in the user's own list
    const workspaces = useWorkspaceStore()
    if (workspaces.linkedWorkspaceId !== null) {
      const listed = await cache.read(Scope.personal(), 'workspace')
      if (cacheIsOvertaken()) return
      pool.importObjects(listed, { scope: Scope.personal(), fromCache: true })
    }
    const workspaceId = workspaces.workspaceToRestore()
    if (workspaceId === null) return

    // However old, the cache is shown: a cursor that can no longer catch
    // up gets a reset from the server (SYNC-G-309, SYNC-S-007)

    // When loading outlasts the start-up time limit, the server may have
    // chosen another workspace, and this one's data doesn't belong then
    const hasMovedOn = () =>
      workspaces.currentWorkspaceId !== null &&
      workspaces.currentWorkspaceId !== workspaceId

    try {
      let anyLoaded = false
      const syncStates = await cache.load(
        [Scope.personal(), Scope.workspace(workspaceId)],
        (scope) =>
          hasMovedOn() || cacheIsOvertaken() || wsStore.hasArrived(scope),
        (scope, objects) => {
          pool.importObjects(objects, { scope, fromCache: true })
          anyLoaded = true
        }
      )
      if (anyLoaded && !hasMovedOn() && !cacheIsOvertaken()) {
        // Now their workspace is known, and before the page could miss them
        commands.forEach(showCreationsOf)
        wsStore.appShown = true
        syncStates.forEach((state) => wsStore.restoreScope(state))
      }
    } finally {
      if (hasMovedOn()) wsStore.leaveWorkspace(workspaceId)
    }
  } catch {
    // IndexedDB might be unavailable — proceed without cache
  } finally {
    reading.stop()
  }
}

function persistReplaceScope(scope: Scope, objects: PoolObject[]): void {
  // Drop any pending debounced writes for this scope — the replace is
  // authoritative and would race with stale buffered saves/removes. The
  // dropped saves are reconciled against the pool after the replace lands
  // (below), so a newer broadcast copy buffered mid-replace isn't lost.
  const droppedSaves = pendingWrites.filter(
    (write): write is PutWrite => write.scope === scope && write.kind === 'put'
  )
  pendingWrites = pendingWrites.filter((write) => write.scope !== scope)

  // The websocket store recorded the sync time and cursor before applying
  // the reset
  const { syncedAt, cursor } = syncStateOf(scope)
  const askedIn = timesStopped
  syncedScopes.delete(scope)
  inOrder(async () => {
    try {
      await poolDb.replaceScope(scope, objects, syncedAt, cursor)
      scopesBehind.delete(scope)
      // Converge the cache to the pool for the saves dropped above: the
      // pool kept the newest copy of each (its replace insert is
      // newer-wins), so re-buffer whatever it holds now. Objects the
      // replace dropped entirely are gone from the pool and stay gone.
      if (askedIn === timesStopped) {
        const pool = useObjectPoolStore()
        for (const dropped of droppedSaves) {
          const current = pool.getServer(
            dropped.object.objectType,
            dropped.object.id
          )
          if (current) {
            pendingWrites.push({ kind: 'put', scope, object: current })
          }
        }
        scheduleFlush()
      }
    } catch (e) {
      scopesBehind.add(scope)
      // Stryker disable next-line StringLiteral: logging only
      console.warn('Failed to replace scope in IndexedDB', e)
    }
  })
}

// The user lost the scope (SYNC-G-701): nothing of it may stay stored,
// not even a write still waiting in the buffer
function persistForgetScope(scope: Scope): void {
  pendingWrites = pendingWrites.filter((write) => write.scope !== scope)
  syncedScopes.delete(scope)
  inOrder(async () => {
    try {
      await poolDb.clearScope(scope)
    } catch (e) {
      // Stryker disable next-line StringLiteral,CallExpression: logging only
      console.warn('Failed to delete a lost scope from IndexedDB', e)
    }
  })
}

// After the writes that were asked for with that cursor
function persistCursorDropped(scope: Scope): void {
  inOrder(async () => {
    try {
      await poolDb.voidCursor(scope)
    } catch (e) {
      // Stryker disable next-line StringLiteral,CallExpression: logging only
      console.warn('Failed to void a cursor in IndexedDB', e)
    }
  })
}

function startPersisting(): void {
  writingFor = useAuthStore().currentUserId
  if (stopListening) return

  const onChange = (change: PoolChange) => {
    if (change.type === 'replaceScope') {
      persistReplaceScope(change.scope, change.objects)
    } else if (change.type === 'import' && change.fromCache) {
      // In memory and in storage alike again, up to the stored cursor
      scopesBehind.delete(change.scope)
    } else if (change.type === 'import') {
      for (const object of change.objects) {
        pendingWrites.push({ kind: 'put', scope: change.scope, object })
      }
      scheduleFlush()
    } else if (change.type === 'set') {
      pendingWrites.push({
        kind: 'put',
        scope: change.scope,
        object: change.object,
      })
      scheduleFlush()
    } else if (change.type === 'remove') {
      for (const scope of change.scopes) {
        pendingWrites.push({
          // Stryker disable next-line StringLiteral: writeObjects deletes whatever isn't a put
          kind: 'delete',
          scope,
          objectType: change.objectType,
          id: change.id,
        })
      }
      scheduleFlush()
    } else if (change.type === 'acceptDeletion') {
      for (const { object, scopes } of change.removed) {
        for (const scope of scopes) {
          pendingWrites.push({
            kind: 'delete',
            scope,
            objectType: object.objectType,
            id: object.id,
            upTo: object.updatedAt,
          })
        }
      }
      // At once, as the queue waits for it (see commandQueue)
      flushWrites()
    } else if (change.type === 'forgetScope') {
      persistForgetScope(change.scope)
    } else if (change.type === 'clearScope') {
      // A workspace switch only frees the memory. Coming back shows the
      // workspace from the cache, so what is buffered goes there now, while
      // the socket still has the cursor that goes with it.
      flushWrites()
    }
  }

  // Also when nothing changed: the user is told how old the cache is
  const onSynced = (event: SyncApplied) => {
    // A reset stores its own sync state
    if (!event.reset) {
      syncedScopes.add(event.scope)
      scheduleFlush()
    }
  }

  // Flush buffered writes when the page becomes hidden so they aren't lost
  // if the tab is backgrounded, frozen for bfcache, or closed
  const onHide = () => {
    if (document.visibilityState === 'hidden') {
      flushWrites()
    }
  }

  onPoolChange(onChange)
  const stopHearing = onSyncApplied(onSynced)
  const stopHearingCursors = onCursorDropped(persistCursorDropped)
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('pagehide', onHide)
  stopListening = () => {
    offPoolChange(onChange)
    stopHearing()
    stopHearingCursors()
    document.removeEventListener('visibilitychange', onHide)
    // Stryker disable next-line StringLiteral,CallExpression: a leftover listener flushes a buffer stop emptied
    window.removeEventListener('pagehide', onHide)
  }
}

// A flush already waiting for idle time finds empty buffers
function stopPersisting(): void {
  stopListening?.()
  stopListening = null
  // Stryker disable next-line CallExpression: a flush after stop finds the buffer empty
  clearTimeout(flushTimer)
  flushTimer = undefined
  pendingWrites = []
  syncedScopes.clear()
  scopesBehind.clear()
  joinedAt.clear()
  timesStopped++
}

/**
 * Singleton service that mirrors pool changes to IndexedDB. Called once
 * from App.vue on startup (loadFromCache + startPersisting) and once from
 * teardownSession on logout/session-expiry (stopPersisting).
 */
export const poolPersistence = {
  loadFromCache,
  startPersisting,
  stopPersisting,
}
