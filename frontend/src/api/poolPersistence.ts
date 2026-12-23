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
import { Scope } from '@/api/scope'
import { watchForSessionChange } from '@/api/signIns'
import { STORAGE_NAMES } from '@/api/storageNames'
import type { PoolChange } from '@/stores/objectPool'
import type { PoolObject, ObjectType, PendingUpdate } from '@/types/pool'
import { OBJECT_TYPES, PRIORITY_TYPES } from '@/types/pool'

// Remaining types, in a sensible dependency order so parent objects always
// arrive in the pool before their children.
// Stryker disable next-line MethodExpression: loading a type twice imports nothing new
const DEFERRED_TYPES: ObjectType[] = OBJECT_TYPES.filter(
  (t) => !PRIORITY_TYPES.includes(t)
)

type PutWrite = Extract<poolDb.ObjectWrite, { kind: 'put' }>

let flushTimer: ReturnType<typeof setTimeout> | undefined
let pendingFlushTimer: ReturnType<typeof setTimeout> | undefined
let pendingWrites: poolDb.ObjectWrite[] = []
let stopListening: (() => void) | null = null
// Whose data this page writes
let writingFor: string | null = null

// Tabs share the storage. Once another tab signed out or signed someone else
// in, it isn't this page's any more (SYNC-G-106); accountWatch.ts starts the
// page again.
function storageIsOurs(): boolean {
  return localStorage.getItem(STORAGE_NAMES.queueOwnerKey) === writingFor
}

async function flushWrites(): Promise<void> {
  const writes = pendingWrites
  pendingWrites = []
  if (storageIsOurs()) {
    await write(writes)
  }
}

async function write(writes: poolDb.ObjectWrite[]): Promise<void> {
  try {
    // As of these objects: a message applied while they are written moves
    // the cursor, but its objects wait for the next flush
    const writtenScopes = new Set(writes.map((write) => write.scope))
    const syncState = [...writtenScopes].map((scope) => ({
      scope,
      syncedAt: syncedAtFor(scope),
      cursor: storedCursorFor(scope),
    }))

    await poolDb.writeObjects(writes)

    // Persist the sync cursor only after the objects it describes are
    // written: cold starts trust it for partial syncs, and a cursor that
    // ran ahead of the object flush (crash in the debounce window) would
    // leave a cache claiming sync N while missing sync N's objects.
    if (storageIsOurs()) {
      for (const { scope, syncedAt, cursor } of syncState) {
        persistSyncedAt(scope, syncedAt)
        persistCursor(scope, cursor)
      }
    }
  } catch (e) {
    // Stryker disable next-line StringLiteral: logging only
    console.warn('Failed to persist pool objects to IndexedDB', e)
  }
}

// The store's Map hands out Vue proxies, which IndexedDB refuses to clone
function plainPendingUpdates(): Map<string, PendingUpdate[]> {
  const plain = new Map<string, PendingUpdate[]>()
  for (const [key, updates] of useObjectPoolStore().pendingUpdates) {
    plain.set(key, JSON.parse(JSON.stringify(updates)) as PendingUpdate[])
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
    whenIdle(() => void flushWrites())
  }, 500)
}

function syncedAtFor(scope: Scope): string | undefined {
  const wsId = Scope.workspaceId(scope)
  // Stryker disable next-line ConditionalExpression: the socket store keeps no sync time for the personal scope
  if (wsId) {
    return useWebSocketStore().getSyncedAt(wsId)
  }
  return undefined
}

function persistSyncedAt(scope: Scope, syncedAt: string | undefined): void {
  if (!syncedAt) return
  // Stryker disable next-line BlockStatement: logging only
  poolDb.saveSyncedAt(scope, syncedAt).catch((e) => {
    // Stryker disable next-line StringLiteral: logging only
    console.warn('Failed to persist syncedAt to IndexedDB', e)
  })
}

// The pull cursor, like syncedAt, only after the objects it describes
function persistCursor(
  scope: Scope,
  cursor: poolDb.StoredCursor | undefined
): void {
  if (!cursor) return
  // Stryker disable next-line BlockStatement: logging only
  poolDb.saveCursor(scope, cursor.serverScope, cursor.cursor).catch((e) => {
    // Stryker disable next-line StringLiteral: logging only
    console.warn('Failed to persist the sync cursor to IndexedDB', e)
  })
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

async function loadFromCache(): Promise<void> {
  const sessionChangedSince = watchForSessionChange()
  try {
    // Phase 1: Read lightweight metadata only. This is fast on all devices
    // and lets us validate the cache identity before reading any objects.
    const { cacheVersion, syncedAt, fullSyncedAt, cursors } =
      await poolDb.loadMeta()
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
    const pendingUpdates = await poolDb.loadPendingUpdatesFromDb()
    if (sessionChangedSince()) return
    pool.restorePendingUpdates(pendingUpdates)

    // Whether a link's workspace is cached shows in the user's own list
    const workspaces = useWorkspaceStore()
    if (workspaces.linkedWorkspaceId !== null) {
      const listed = await poolDb.loadObjectsByType(
        Scope.personal(),
        'workspace'
      )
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
        const objects = await poolDb.loadObjectsByType(scope, type)
        if (cacheIsOvertaken()) return
        if (objects.length > 0) {
          pool.importObjects(objects, { scope, fromCache: true })
          anyLoaded = true
        }
      }
    }

    if (dropIfOvertaken(workspaceId) || !anyLoaded) return

    wsStore.hasCachedData = true

    // Restore the cursors so the next sync can be partial. Only after a
    // successful hydration: a partial sync is only sound against the cached
    // baseline these cursors were saved with.
    const workspaceSyncedAt = syncedAt.get(workspaceScope)
    const workspaceFullSyncedAt = fullSyncedAt.get(workspaceScope)
    if (workspaceSyncedAt) {
      wsStore.restoreSyncTimestamp(workspaceId, workspaceSyncedAt)
    }
    if (workspaceFullSyncedAt) {
      wsStore.restoreFullSyncTimestamp(workspaceId, workspaceFullSyncedAt)
    }
    for (const scope of scopesToLoad) {
      const stored = cursors.get(scope)
      if (stored) {
        wsStore.restoreCursor(stored.serverScope, stored.cursor)
      }
    }
  } catch {
    // IndexedDB might be unavailable — proceed without cache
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

  // A replace comes from a full sync, whose timestamps the websocket store
  // recorded before applying — persist them atomically with the objects so
  // the cursors and the reconciliation cadence survive restarts.
  let syncedAt: string | undefined
  let fullSyncedAt: string | undefined
  const wsId = Scope.workspaceId(scope)
  // Stryker disable next-line ConditionalExpression: the socket store keeps no sync time for the personal scope
  if (wsId) {
    const wsStore = useWebSocketStore()
    syncedAt = wsStore.getSyncedAt(wsId) ?? undefined
    fullSyncedAt = wsStore.getFullSyncedAt(wsId) ?? undefined
  }

  void poolDb
    .replaceScope(
      scope,
      objects,
      syncedAt,
      fullSyncedAt,
      storedCursorFor(scope)
    )
    .then(() => {
      // Converge the cache to the pool for the saves dropped above: the
      // pool kept the newest copy of each (its replace insert is
      // newer-wins), so re-buffer whatever it holds now. Objects the
      // replace dropped entirely are gone from the pool and stay gone.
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
    })
    .catch((e) => {
      // Stryker disable next-line StringLiteral: logging only
      console.warn('Failed to replace scope in IndexedDB', e)
    })
}

// The user lost the scope (SYNC-G-701): nothing of it may stay stored,
// not even a write still waiting in the buffer
function persistForgetScope(scope: Scope): void {
  pendingWrites = pendingWrites.filter((write) => write.scope !== scope)
  // Stryker disable next-line BlockStatement: logging only
  poolDb.clearScope(scope).catch((e) => {
    // Stryker disable next-line StringLiteral,CallExpression: logging only
    console.warn('Failed to delete a lost scope from IndexedDB', e)
  })
}

function startPersisting(): void {
  writingFor = useAuthStore().currentUserId
  if (stopListening) return

  const onChange = (change: PoolChange) => {
    if (change.type === 'replaceScope') {
      if (storageIsOurs()) {
        persistReplaceScope(change.scope, change.objects)
      }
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
    } else if (change.type === 'forgetScope') {
      if (storageIsOurs()) {
        persistForgetScope(change.scope)
      }
    }
    // A clearScope leaves the cache alone: it frees the in-memory pool on a
    // workspace switch, and the cache must survive so a switch-back can
    // rehydrate without refetching everything that hasn't changed. Losing a
    // workspace goes through forgetScope.
  }

  // Flush buffered writes when the page becomes hidden so they aren't lost
  // if the tab is backgrounded, frozen for bfcache, or closed
  const onHide = () => {
    if (document.visibilityState === 'hidden') {
      void flushWrites()
    }
  }

  onPoolChange(onChange)
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('pagehide', onHide)
  stopListening = () => {
    offPoolChange(onChange)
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
