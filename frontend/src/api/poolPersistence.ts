import {
  useObjectPoolStore,
  onPoolChange,
  offPoolChange,
} from '@/stores/objectPool'
import { useAuthStore } from '@/stores/auth'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import * as poolDb from '@/api/poolDb'
import { CACHE_VERSION } from '@/api/poolDb'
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
import { removedBy } from '@/stores/optimisticChanges'
import type { PoolChange } from '@/stores/objectPool'
import type { PoolObject, ObjectType, PendingUpdate } from '@/types/pool'
import { OBJECT_TYPES, PRIORITY_TYPES } from '@/types/pool'
import { plainCopy } from '@/utils/plainCopy'
import { withinLimit } from '@/utils/withinLimit'

// Remaining types, in a sensible dependency order so parent objects always
// arrive in the pool before their children.
// Stryker disable next-line MethodExpression: loading a type twice imports nothing new
const DEFERRED_TYPES: ObjectType[] = OBJECT_TYPES.filter(
  (t) => !PRIORITY_TYPES.includes(t)
)

const QUEUE_READ_LIMIT_MS = 1_000

type PutWrite = Extract<poolDb.ObjectWrite, { kind: 'put' }>

let flushTimer: ReturnType<typeof setTimeout> | undefined
let pendingFlushTimer: ReturnType<typeof setTimeout> | undefined
let pendingWrites: poolDb.ObjectWrite[] = []
// Scopes that synced since the last flush, whether that brought objects or not
const syncedScopes = new Set<Scope>()
// Scopes a write failed for. What is stored of them misses changes, so their
// stored cursor stays where it was: from there, the next load of the cache
// gets those changes from the server again.
const scopesBehind = new Set<Scope>()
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
    await poolDb.writeObjects(
      writes,
      syncStates.filter(({ scope }) => !scopesBehind.has(scope))
    )
  } catch (e) {
    for (const { scope } of writes) {
      scopesBehind.add(scope)
    }
    // Stryker disable next-line StringLiteral: logging only
    console.warn('Failed to persist pool objects to IndexedDB', e)
  }
}

function plainPendingUpdates(): Map<string, PendingUpdate[]> {
  const plain = new Map<string, PendingUpdate[]>()
  for (const [key, updates] of useObjectPoolStore().pendingUpdates) {
    plain.set(key, plainCopy(updates))
  }
  return plain
}

function schedulePendingFlush(): void {
  if (pendingFlushTimer) return
  pendingFlushTimer = setTimeout(() => {
    pendingFlushTimer = undefined
    if (storageIsOurs()) {
      // Stryker disable next-line BlockStatement: logging only
      poolDb.savePendingUpdates(plainPendingUpdates()).catch((e) => {
        // Stryker disable next-line StringLiteral: logging only
        console.warn('Failed to persist pending updates to IndexedDB', e)
      })
    }
  }, 500)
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
    cursor: storedCursorFor(scope),
  }
}

function syncedAtFor(scope: Scope): string | undefined {
  const wsId = Scope.workspaceId(scope)
  // Stryker disable next-line ConditionalExpression: the socket store keeps no sync time for the personal scope
  if (wsId) {
    return useWebSocketStore().getSyncedAt(wsId)
  }
  return undefined
}

function storedCursorFor(scope: Scope): poolDb.StoredCursor | undefined {
  const wsStore = useWebSocketStore()
  const serverScope = wsStore.serverScopeOf(scope)
  if (serverScope) {
    const cursor = wsStore.getCursor(serverScope)
    if (cursor) {
      return { serverScope, cursor }
    }
  }
  return undefined
}

// When loading outlasts the start-up time limit, the server may have chosen
// another workspace than the one being loaded, whose data then doesn't belong
function dropIfOvertaken(loadingWorkspaceId: string): boolean {
  const current = useWorkspaceStore().currentWorkspaceId
  const overtaken = current !== null && current !== loadingWorkspaceId
  if (overtaken) {
    useObjectPoolStore().clearScope(Scope.workspace(loadingWorkspaceId))
  }
  return overtaken
}

// None when a stuck queue doesn't answer: the cache shows without it too, and
// what the user deleted then shows until the queue starts
function queuedCommands(): Promise<StoredCommand[]> {
  return withinLimit(
    getPendingCommands().catch(() => []),
    QUEUE_READ_LIMIT_MS,
    []
  )
}

async function loadFromCache(): Promise<void> {
  const sessionChangedSince = watchForSessionChange()
  const cache = startReadingCache()
  try {
    // Phase 1: Read lightweight metadata only. This is fast on all devices
    // and lets us validate the cache identity before reading any objects.
    const { cacheVersion, syncedAt, cursors } = await poolDb.loadMeta()
    if (cacheVersion !== CACHE_VERSION) {
      await poolDb.clearAll()
      return
    }

    const pool = useObjectPoolStore()
    const wsStore = useWebSocketStore()
    // The server's data is newer, or the cache isn't the current user's
    const cacheIsOvertaken = () => wsStore.hasSynced || sessionChangedSince()

    // Restore pending overlays before anything can abort the load: they
    // represent commands still in the queue — the replay's rollback needs
    // their ids registered, and the user's offline changes must be visible
    // — regardless of how the object cache races the first sync.
    const [pendingUpdates, commands] = await Promise.all([
      poolDb.loadPendingUpdatesFromDb(),
      queuedCommands(),
    ])
    if (sessionChangedSince()) return
    pool.restorePendingUpdates(pendingUpdates)
    const removed = commands.flatMap((command) => removedBy(command.optimistic))
    pool.hide(removed.map(({ object }) => object))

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

    const workspaceScope = Scope.workspace(workspaceId)
    const scopesToLoad = [Scope.personal(), workspaceScope]

    // Priority types first so the app shell can render at once, then the
    // rest, yielding between types so the browser can paint frames as data
    // arrives. Once the server has synced, the cache is stale: stop, and
    // leave the cursors the server set alone.
    let anyLoaded = false
    for (const type of [...PRIORITY_TYPES, ...DEFERRED_TYPES]) {
      if (dropIfOvertaken(workspaceId) || cacheIsOvertaken()) return
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      for (const scope of scopesToLoad) {
        const objects = await cache.read(scope, type)
        if (cacheIsOvertaken()) return
        if (objects.length > 0 && !wsStore.hasArrived(scope)) {
          pool.importObjects(objects, { scope, fromCache: true })
          anyLoaded = true
        }
      }
    }

    if (dropIfOvertaken(workspaceId) || !anyLoaded) return

    wsStore.hasCachedData = true

    // Restore the cursors, so the next pull brings only what came after them.
    // Only after a successful hydration: they describe the cached objects
    // they were saved with.
    const workspaceSyncedAt = syncedAt.get(workspaceScope)
    if (workspaceSyncedAt) {
      wsStore.restoreSyncTimestamp(workspaceId, workspaceSyncedAt)
    }
    for (const scope of scopesToLoad) {
      const stored = cursors.get(scope)
      if (stored && !wsStore.hasArrived(scope)) {
        wsStore.restoreCursor(stored.serverScope, stored.cursor)
      }
    }
  } catch {
    // IndexedDB might be unavailable — proceed without cache
  } finally {
    cache.stop()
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
function persistCursorDropped(serverScope: string): void {
  const scope = Scope.fromServer(serverScope)
  if (scope) {
    inOrder(async () => {
      try {
        await poolDb.voidCursor(scope)
      } catch (e) {
        // Stryker disable next-line StringLiteral,CallExpression: logging only
        console.warn('Failed to void a cursor in IndexedDB', e)
      }
    })
  }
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
      schedulePendingFlush()
    } else if (change.type === 'set') {
      pendingWrites.push({
        kind: 'put',
        scope: change.scope,
        object: change.object,
      })
      scheduleFlush()
      schedulePendingFlush()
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
      schedulePendingFlush()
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
      schedulePendingFlush()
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
    const scope = Scope.fromServer(event.scope)
    // A reset stores its own sync state
    if (scope && !event.reset) {
      syncedScopes.add(scope)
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
  clearTimeout(pendingFlushTimer)
  pendingFlushTimer = undefined
  pendingWrites = []
  syncedScopes.clear()
  scopesBehind.clear()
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
