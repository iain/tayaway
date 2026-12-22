import { STORAGE_NAMES } from '@/api/storageNames'
import { restartPage } from '@/api/restartPage'
import { useAuthStore } from '@/stores/auth'

function showsUser(): boolean {
  return useAuthStore().currentUserId !== null
}

function storageIsTheirs(): boolean {
  const owner = localStorage.getItem(STORAGE_NAMES.queueOwnerKey)
  return owner === useAuthStore().currentUserId
}

async function loginAfterExpiry(): Promise<string> {
  const { default: router } = await import('@/router')
  const login = { name: 'login', query: { reason: 'session_revoked' } }
  return router.resolve(login).href
}

/**
 * The browser's tabs share their session and storage. When another tab signs
 * out or signs someone else in, this page still shows the previous user and
 * would go on writing their data where the next user's belongs. It starts
 * again instead, as whoever is signed in by then.
 */
export function watchForAccountChange(): () => void {
  let restarting = false

  function restart(targetUrl?: string): void {
    if (!restarting) {
      restarting = true
      void restartPage(targetUrl)
    }
  }

  function restartIfNotOurs(): void {
    if (showsUser() && !storageIsTheirs()) {
      restart()
    }
  }

  function onStorage(event: StorageEvent): void {
    const cleared = event.key === null
    if (cleared || event.key === STORAGE_NAMES.queueOwnerKey) {
      restartIfNotOurs()
    } else if (
      event.key === STORAGE_NAMES.sessionEndedKey &&
      event.newValue !== null &&
      showsUser()
    ) {
      // The login page then says that their unsent changes are kept
      void loginAfterExpiry().then(restart)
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
