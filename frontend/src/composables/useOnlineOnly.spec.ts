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
})
