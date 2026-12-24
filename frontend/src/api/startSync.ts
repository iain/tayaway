import { useSyncStatusStore } from '@/stores/syncStatus'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import { poolPersistence } from '@/api/poolPersistence'
import { watchForSessionChange } from '@/api/signIns'

// A wedged IndexedDB (e.g. a version-change open blocked forever by an old
// tab) must not keep the app from ever connecting — proceed without the
// cache after this long. Cursors won't be restored then, so every scope
// loads whole: slower, but correct.
const CACHE_HYDRATION_TIMEOUT_MS = 5_000

// Starts sync for a signed-in user, in the order the stores depend on. The
// app calls it once mounted; the sync simulation (src/test/sim) calls it on
// every simulated start, so both start the same way.
export async function startSync(): Promise<void> {
  const sessionChangedSince = watchForSessionChange()
  // Before the cache is read, as what it reads can be older than what
  // another tab tells meanwhile
  useCommandQueueStore().holdOutcomes()
  // Cache hydration must complete before the command queue replays: a
  // replay rejection rolls back pending overlays by id, which only works
  // once loadFromCache has restored them, and the rollback only reaches
  // the IDB cache once startPersisting is registered.
  //
  // Offline, the socket never authenticates, so the workspace selection
  // comes from the cache. Chained on the load itself rather than the
  // race, so a slow hydration that loses to the timeout still selects.
  const cacheLoaded = poolPersistence.loadFromCache().then(() => {
    if (!sessionChangedSince()) {
      useWorkspaceStore().restoreFromCache()
    }
  })
  await Promise.race([
    cacheLoaded,
    new Promise<void>((resolve) =>
      setTimeout(resolve, CACHE_HYDRATION_TIMEOUT_MS)
    ),
  ])
  // The session may have ended meanwhile, and a new sign-in starts itself
  if (!sessionChangedSince()) {
    await startWithCache()
  }
}

async function startWithCache(): Promise<void> {
  poolPersistence.startPersisting()
  // The queue re-marks still-queued creates as temp before the socket
  // connects — a reconciliation full sync arriving first would otherwise
  // drop those optimistic objects.
  await useCommandQueueStore().initialize()
  // Ask for durable storage and notice if it was deleted (SYNC-G-105)
  void useSyncStatusStore().checkStorage()
  // Connect last: it pulls from the cursors loadFromCache restored, which
  // must describe what is actually in the pool.
  void useWebSocketStore().connect()
}
