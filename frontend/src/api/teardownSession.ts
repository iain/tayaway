import { deleteQueue } from '@/api/commandDb'
import { restartAtHome } from '@/api/restartPage'
import { countSessionEnd } from '@/api/signIns'
import { queueClosed } from '@/api/storageClosed'
import { STORAGE_NAMES } from '@/api/storageNames'
import { markStorageBeingCleared } from '@/api/storageOwner'

export interface TeardownOptions {
  // Session expiry keeps the queue for the same user's next sign-in
  // (SYNC-G-108), together with the marker that says whose it is.
  keepQueue?: boolean
  // Another tab already prepared the storage for the next user, so only what
  // this page itself holds has to go
  keepStorage?: boolean
}

/**
 * Shared session teardown used by both the logout flow and the session-
 * expired flow. Stops pool persistence, resets the WebSocket store, clears
 * the command queue (unless keepQueue), wipes the IndexedDB pool cache, resets
 * Pinia stores that are safe to reset from outside, clears localStorage,
 * and clears user-scoped HTTP caches (preserving the workbox precache).
 *
 * Callers are responsible for anything auth-store-specific (clearing the
 * in-memory user state or resetting the auth store) and for navigation
 * after teardown. Keeping the common teardown in one place means any
 * future offline-correctness fix (like the earlier cache-nuke removal)
 * only has to be made once.
 *
 * Uses dynamic imports to mirror the pattern in sessionExpired.ts and
 * avoid bringing the full store graph into any file that needs teardown.
 */
export function teardownSession(options: TeardownOptions = {}): Promise<void> {
  const teardown = clearSession(options)
  latestTeardown = teardown.catch(() => {})
  return teardown
}

let latestTeardown: Promise<void> = Promise.resolve()

// A sign-in waits for it, or it would clear what the new session stores
export function untilTornDown(): Promise<void> {
  return latestTeardown
}

async function clearSession(options: TeardownOptions): Promise<void> {
  // First, so an answer that arrives meanwhile isn't kept
  countSessionEnd()

  const { poolPersistence } = await import('@/api/poolPersistence')
  poolPersistence.stopPersisting()

  const { useWebSocketStore } = await import('@/stores/websocket')
  useWebSocketStore().$reset()

  if (options.keepStorage) {
    const { useCommandQueueStore } = await import('@/stores/commandQueue')
    useCommandQueueStore().$reset()
  } else {
    await clearStorage(options)
  }

  const { useObjectPoolStore } = await import('@/stores/objectPool')
  useObjectPoolStore().$reset()

  const { useWorkspaceStore } = await import('@/stores/workspace')
  useWorkspaceStore().$reset()

  if (!options.keepStorage) {
    clearLocalStorage(options)
    if (queueClosed.value && !options.keepQueue) {
      // Only a new start opens a queue again
      await restartAtHome()
    }
  }
}

async function clearStorage(options: TeardownOptions): Promise<void> {
  if (options.keepQueue) {
    localStorage.setItem(STORAGE_NAMES.sessionEndedKey, String(Date.now()))
  } else {
    markStorageBeingCleared()
  }

  // One that can't be cleared doesn't keep the others from it. The next start
  // tries again.
  const results = await Promise.allSettled([
    clearQueue(options),
    clearPoolCache(),
    clearHttpCaches(),
  ])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
}

async function clearQueue(options: TeardownOptions): Promise<void> {
  if (!options.keepQueue) {
    const { useCommandQueueStore } = await import('@/stores/commandQueue')
    try {
      await useCommandQueueStore().reset()
    } catch (error) {
      console.warn("Deleting the queue, as it can't be cleared:", error)
      await deleteQueue()
    }
  }
}

async function clearPoolCache(): Promise<void> {
  const { clearAll } = await import('@/api/poolDb')
  await clearAll()
}

async function clearHttpCaches(): Promise<void> {
  const { clearUserCaches } = await import('@/api/clearUserCaches')
  await clearUserCaches()
}

function storedKeys(): string[] {
  return Array.from({ length: localStorage.length }, (_, index) =>
    localStorage.key(index)!
  )
}

function clearLocalStorage(options: TeardownOptions): void {
  if (options.keepQueue) {
    // Never without whose it is: another tab would take that for a sign-out
    for (const key of storedKeys()) {
      if (key !== STORAGE_NAMES.queueOwnerKey) {
        localStorage.removeItem(key)
      }
    }
  } else {
    localStorage.clear()
  }
}
