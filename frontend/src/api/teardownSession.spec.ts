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

const queue = vi.hoisted(() => ({ reset: vi.fn() }))
vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => queue,
}))

const LAST_USER_ID_KEY = 'tayaway_last_user_id'

describe('teardownSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    queue.reset.mockClear()
    localStorage.clear()
  })

  it('[SYNC-G-106] deletes the queue and whose it was on sign-out', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')

    await teardownSession()

    expect(queue.reset).toHaveBeenCalledOnce()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBeNull()
  })

  it('[SYNC-G-108] keeps the queue and whose it is when the session expires', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    localStorage.setItem('other', 'x')

    await teardownSession({ keepQueue: true })

    expect(queue.reset).not.toHaveBeenCalled()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
    expect(localStorage.getItem('other')).toBeNull()
  })

  it('keeps no owner when there was none', async () => {
    await teardownSession({ keepQueue: true })

    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBeNull()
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
