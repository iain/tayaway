import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWebSocketStore } from '@/stores/websocket'
import { teardownSession } from './teardownSession'

vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { stopPersisting: vi.fn() },
}))

vi.mock('@/api/poolDb', () => ({
  clearAll: vi.fn(),
}))

vi.mock('@/api/clearUserCaches', () => ({
  clearUserCaches: vi.fn(),
}))

vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => ({ reset: vi.fn() }),
}))

describe('teardownSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  // The pool is wiped, so the next sign-in must pull every scope whole
  it('forgets the sync cursors of the signed-out session', async () => {
    const websocket = useWebSocketStore()
    websocket.restoreCursor('workspace:ws-1', 'cursor-1')

    await teardownSession()

    expect(websocket.getCursor('workspace:ws-1')).toBeUndefined()
    expect(websocket.isComplete('workspace:ws-1')).toBe(false)
  })
})
