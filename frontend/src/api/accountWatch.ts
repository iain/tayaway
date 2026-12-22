import { STORAGE_NAMES } from '@/api/storageNames'
import { restartPage } from '@/api/restartPage'
import { useAuthStore } from '@/stores/auth'

/**
 * The browser's tabs share their session and storage. When another tab signs
 * out or signs someone else in, this page still shows the previous user and
 * would go on writing their data where the next user's belongs. It starts
 * again instead, as whoever is signed in by then.
 */
export function watchForAccountChange(): () => void {
  let restarting = false

  function restart(): void {
    if (!restarting) {
      restarting = true
      void restartPage()
    }
  }

  function restartIfNotOurs(): void {
    const userId = useAuthStore().currentUserId
    const owner = localStorage.getItem(STORAGE_NAMES.queueOwnerKey)
    if (userId !== null && owner !== userId) {
      restart()
    }
  }

  function onStorage(event: StorageEvent): void {
    const cleared = event.key === null
    if (cleared && useAuthStore().currentUserId !== null) {
      // Also when the owner is the same: their session expired
      restart()
    } else if (event.key === STORAGE_NAMES.queueOwnerKey) {
      restartIfNotOurs()
    }
  }

  window.addEventListener('storage', onStorage)
  // A tab the browser had frozen may have missed the event
  document.addEventListener('visibilitychange', restartIfNotOurs)

  return () => {
    window.removeEventListener('storage', onStorage)
    document.removeEventListener('visibilitychange', restartIfNotOurs)
  }
}
