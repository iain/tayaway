import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'

import {
  ONLINE_ONLY_ACTIONS,
  useOnlineOnly,
  isOnlineOnly,
} from './useOnlineOnly'

describe('online-only actions', () => {
  it('[SYNC-G-706] declares which actions need a connection', () => {
    expect(isOnlineOnly('manageSessions')).toBe(true)
    expect(isOnlineOnly('renameEvent')).toBe(false)
  })

  it('[SYNC-G-706] says before starting that an action needs a connection', async () => {
    const { available, reason } = useOnlineOnly('manageSessions')
    expect(available.value).toBe(true)

    window.dispatchEvent(new Event('offline'))
    await nextTick()

    expect(available.value).toBe(false)
    expect(reason.value).toBe('Managing sessions needs a connection.')
    window.dispatchEvent(new Event('online'))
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
    window.dispatchEvent(new Event('offline'))

    expect(useOnlineOnly(action).reason.value).toBe(
      `${label} needs a connection.`
    )
    window.dispatchEvent(new Event('online'))
  })

  // These are plain requests, which work whenever the browser has a
  // network: the sync connection may still be opening, or be shown as
  // offline for a while after it recovered (SYNC-G-1010)
  it.each(ONLINE_ONLY_ACTIONS)(
    '[SYNC-G-706] lets %s start without a sync connection while the browser is online',
    async (action) => {
      const { available, reason } = useOnlineOnly(action)
      expect([available.value, reason.value]).toEqual([true, null])

      window.dispatchEvent(new Event('offline'))
      await nextTick()

      expect(available.value).toBe(false)
      window.dispatchEvent(new Event('online'))
    }
  )
})
