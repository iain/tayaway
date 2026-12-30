import { useSyncStatusStore } from '@/stores/syncStatus'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import { useObjectPoolStore } from '@/stores/objectPool'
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
  useCommandQueueStore().beginStart()
  // The cache has to be loaded before the queue sends anything: the answers
  // change the objects in the pool, and only reach the cache once
  // startPersisting is registered.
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
    // Not before the queue has started, as they show what waits in it. With a
    // connection, the server's list opens them too.
    void cacheLoaded.then(() => {
      if (!sessionChangedSince()) {
        openCachedWorkspaces()
      }
    })
  }
}

// The start itself only waits for the workspace that is showing
function openCachedWorkspaces(): void {
  const pool = useObjectPoolStore()
  const workspaces = useWorkspaceStore()
  const known = workspaces.allWorkspaces.filter(
    // The server doesn't have one that is still to be created
    ({ id }) => workspaces.isYours(id) && !pool.isTemp(id)
  )
  useWebSocketStore().openInTurn(known.map(({ id }) => id))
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
