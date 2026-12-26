import { restartAtHome } from '@/api/restartPage'
import { watchForSignIn } from '@/api/signIns'
import { storageClosed } from '@/api/storageClosed'
import type { RouteLocationRaw } from 'vue-router'

let handling: Promise<boolean> | null = null

/**
 * Ends the session after the server refused it, unless it turns out to be
 * valid. Tells whether the user is signed out now. Requests refused at the
 * same time share one answer.
 *
 * `confirmed`: /auth/me itself said so, so there is no need to ask it.
 */
export function handleSessionExpired(
  options: { confirmed?: boolean } = {}
): Promise<boolean> {
  handling ??= endSession(options.confirmed ?? false).finally(() => {
    handling = null
  })
  return handling
}

async function endSession(confirmed: boolean): Promise<boolean> {
  const { useAuthStore } = await import('@/stores/auth')
  const authStore = useAuthStore()

  // Already logged out — nothing to do
  if (!authStore.isAuthenticated) return true

  const signedInSince = watchForSignIn()
  const { default: router } = await import('@/router')
  const { teardownSession } = await import('@/api/teardownSession')
  const ended = confirmed || (await authStore.sessionHasEnded())
  if (!authStore.isAuthenticated) {
    // Signed out meanwhile, which cleans up after itself
    return true
  } else if (ended && !signedInSince()) {
    // Leaving for the login page can wait for the server, so nothing here
    // waits for that
    let login: RouteLocationRaw = { name: 'login' }
    let cleared = false
    try {
      if (!(await authStore.finishLostSignOut())) {
        authStore.$reset()
        await teardownSession({ keepQueue: true })
        login = { name: 'login', query: { reason: 'session_revoked' } }
      }
      cleared = !storageClosed.value
    } catch (error) {
      console.error('Could not clear the ended session:', error)
    }
    if (cleared) {
      void router.push(login)
    } else {
      // Only a new start opens the storage again. It also clears what an
      // ended session left behind, once there is no user to start with.
      authStore.$reset()
      await restartAtHome()
    }
    return true
  } else {
    return false
  }
}
