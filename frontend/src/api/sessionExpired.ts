let handling = false

export interface SessionExpiredOptions {
  // /auth/me itself said so, so there is no need to ask it
  confirmed?: boolean
}

export async function handleSessionExpired(
  options: SessionExpiredOptions = {}
): Promise<void> {
  // Prevent multiple concurrent redirects
  if (handling) return
  handling = true

  try {
    const { useAuthStore } = await import('@/stores/auth')
    const authStore = useAuthStore()

    // Already logged out — nothing to do
    if (!authStore.isAuthenticated) return

    const { default: router } = await import('@/router')
    if (!options.confirmed && !(await authStore.sessionHasEnded())) return

    if (await authStore.finishLostSignOut()) {
      await router.push({ name: 'login' })
    } else {
      const { teardownSession } = await import('@/api/teardownSession')
      authStore.$reset()
      await teardownSession({ keepQueue: true })
      await router.push({ name: 'login', query: { reason: 'session_revoked' } })
    }
  } finally {
    handling = false
  }
}
