import { describe, it, expect, vi } from 'vitest'
import { reactive, nextTick } from 'vue'

const status = reactive({ connection: 'connected' as string })
vi.mock('@/stores/syncStatus', () => ({ useSyncStatusStore: () => status }))

import { useOnlineOnly, isOnlineOnly } from './useOnlineOnly'

describe('online-only actions', () => {
  it('[SYNC-G-706] declares which actions need a connection', () => {
    expect(isOnlineOnly('manageSessions')).toBe(true)
    expect(isOnlineOnly('renameEvent')).toBe(false)
  })

  it('[SYNC-G-706] says before starting that an action needs a connection', async () => {
    const { available, reason } = useOnlineOnly('manageSessions')
    expect(available.value).toBe(true)

    status.connection = 'offline'
    await nextTick()

    expect(available.value).toBe(false)
    expect(reason.value).toBe('Managing sessions needs a connection.')
    status.connection = 'connected'
  })

  it.each([
    ['signIn', 'Signing in'],
    ['changeEmail', 'Changing your email address'],
    ['managePasskeys', 'Managing passkeys'],
    ['manageSessions', 'Managing sessions'],
    ['managePushNotifications', 'Setting up push notifications'],
    ['notificationSettings', 'Changing notification settings'],
    ['acceptInvite', 'Accepting an invite'],
  ] as const)('[SYNC-G-706] names %s as "%s"', (action, label) => {
    status.connection = 'offline'
    window.dispatchEvent(new Event('offline'))

    expect(useOnlineOnly(action).reason.value).toBe(
      `${label} needs a connection.`
    )
    status.connection = 'connected'
    window.dispatchEvent(new Event('online'))
  })

  // Before signing in there is no sync connection to go by, only the
  // browser's own idea of being online
  it.each(['signIn', 'acceptInvite'] as const)(
    '[SYNC-G-706] lets %s start without a sync connection while the browser is online',
    async (action) => {
      status.connection = 'offline'
      const { available } = useOnlineOnly(action)
      expect(available.value).toBe(true)

      window.dispatchEvent(new Event('offline'))
      await nextTick()

      expect(available.value).toBe(false)
      window.dispatchEvent(new Event('online'))
      status.connection = 'connected'
    }
  )

  it('[SYNC-G-706] lets an action start on a poor connection', () => {
    status.connection = 'degraded'

    const { available, reason } = useOnlineOnly('signIn')

    expect([available.value, reason.value]).toEqual([true, null])
    status.connection = 'connected'
  })
})
