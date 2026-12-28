import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWebSocketStore } from '@/stores/websocket'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import { Scope } from '@/api/scope'
import { BEING_CLEARED, STORAGE_NAMES } from '@/api/storageNames'
import type { PoolObject } from '@/types/pool'
import { poolPersistence } from '@/api/poolPersistence'
import { watchForSessionChange } from '@/api/signIns'
import { clearAll } from '@/api/poolDb'
import { clearUserCaches } from '@/api/clearUserCaches'
import { stopPushHere } from '@/api/browserPush'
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

const queue = vi.hoisted(() => ({ reset: vi.fn(), $reset: vi.fn() }))
vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => queue,
}))

vi.mock('@/api/browserPush', () => ({ stopPushHere: vi.fn() }))

const LAST_USER_ID_KEY = 'tayaway_last_user_id'

describe('teardownSession', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    queue.reset.mockClear()
    vi.mocked(stopPushHere).mockClear()
    localStorage.clear()
  })

  it('[SYNC-G-106] deletes the queue and whose it was on sign-out', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')

    await teardownSession()

    expect(queue.reset).toHaveBeenCalledOnce()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBeNull()
  })

  it('[SYNC-G-115] tells requests under way that their session ended, before clearing anything', async () => {
    const sessionEndedSince = watchForSessionChange()
    vi.mocked(poolPersistence.stopPersisting).mockImplementationOnce(() => {
      expect(sessionEndedSince()).toBe(true)
    })

    await teardownSession()

    expect(poolPersistence.stopPersisting).toHaveBeenCalled()
    expect(sessionEndedSince()).toBe(true)
  })

  it('[SYNC-G-108] keeps the queue and whose it is when the session expires', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    localStorage.setItem('other', 'x')

    await teardownSession({ keepQueue: true })

    expect(queue.reset).not.toHaveBeenCalled()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
    expect(localStorage.getItem('other')).toBeNull()
  })

  it('[SYNC-G-106] clears the cached data also when the queue cannot be, and leaves that to the next start', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    queue.reset.mockRejectedValueOnce(new Error('Closed'))
    vi.mocked(clearAll).mockClear()

    await expect(teardownSession()).rejects.toThrow('Closed')

    expect(clearAll).toHaveBeenCalledOnce()
    expect(clearUserCaches).toHaveBeenCalled()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe(BEING_CLEARED)
  })

  it('keeps the push subscription the server has yet to hear about', async () => {
    localStorage.setItem(STORAGE_NAMES.pushUnregisteredKey, '{}')

    await teardownSession({ keepQueue: true })

    expect(localStorage.getItem(STORAGE_NAMES.pushUnregisteredKey)).toBe('{}')
  })

  it('stops push in this browser once the user is done with it', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    vi.mocked(stopPushHere).mockImplementationOnce(async () => {
      // It leaves the push of whoever the storage is for alone
      expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe(BEING_CLEARED)
    })

    await teardownSession()

    expect(stopPushHere).toHaveBeenCalledOnce()
  })

  // Whoever signs in next waits for that marker, and a start that finds it
  // finishes the clean-up
  it('has stopped push before it says the storage is cleared', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    let stopped = () => {}
    vi.mocked(stopPushHere).mockReturnValueOnce(
      new Promise((resolve) => (stopped = resolve))
    )

    const teardown = teardownSession()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe(BEING_CLEARED)

    stopped()
    await teardown
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBeNull()
  })

  it.each([{ keepQueue: true }, { keepStorage: true }])(
    'keeps push on with %o',
    async (options) => {
      await teardownSession(options)

      expect(stopPushHere).not.toHaveBeenCalled()
    }
  )

  it('keeps no owner when there was none', async () => {
    await teardownSession({ keepQueue: true })

    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBeNull()
  })

  // The pool is wiped, so the next sign-in must pull every scope whole
  it('[SYNC-G-115] forgets the sync cursors of the signed-out session', async () => {
    const websocket = useWebSocketStore()
    websocket.restoreScope({
      scope: Scope.workspace('ws-1'),
      cursor: 'cursor-1',
    })

    await teardownSession()

    expect(websocket.getCursor(Scope.workspace('ws-1'))).toBeUndefined()
    expect(websocket.isComplete(Scope.workspace('ws-1'))).toBe(false)
  })

  // The next user starts as after a reload: nothing of this one in memory
  it('[SYNC-G-115] forgets the objects and the workspace of the signed-out session', async () => {
    useObjectPoolStore().set(
      {
        id: 'list-1',
        objectType: 'taskList',
        name: 'Alice groceries',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as unknown as PoolObject,
      { scope: Scope.workspace('ws-1') }
    )
    useWorkspaceStore().currentWorkspaceId = 'ws-1'

    await teardownSession()

    expect(useObjectPoolStore().get('taskList', 'list-1')).toBeUndefined()
    expect(useWorkspaceStore().currentWorkspaceId).toBeNull()
  })

  // Another tab would take a missing owner for a sign-out, and the queue for
  // nobody's
  it('[SYNC-G-108] tells the other tabs that the session expired, and whose the storage is throughout', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    localStorage.setItem('other', 'value')
    vi.mocked(localStorage.clear).mockClear()
    vi.mocked(localStorage.removeItem).mockClear()

    await teardownSession({ keepQueue: true })

    expect(localStorage.setItem).toHaveBeenCalledWith(
      STORAGE_NAMES.sessionEndedKey,
      expect.any(String)
    )
    expect(localStorage.clear).not.toHaveBeenCalled()
    expect(localStorage.removeItem).not.toHaveBeenCalledWith(LAST_USER_ID_KEY)
    expect(localStorage.length).toBe(1)
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
  })

  it('[SYNC-G-106] takes the storage from the other tabs before clearing it', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    let ownerDuringClear: string | null = null
    vi.mocked(clearAll).mockImplementationOnce(async () => {
      ownerDuringClear = localStorage.getItem(LAST_USER_ID_KEY)
    })

    await teardownSession()

    // Still someone's: when interrupted, the next start clears it again
    expect(ownerDuringClear).not.toBeNull()
    expect(ownerDuringClear).not.toBe('user-1')
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBeNull()
  })

  it('[SYNC-G-106] forgets only what the page holds when another tab prepared the storage', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-2')
    const pool = useObjectPoolStore()
    pool.importObjects(
      [
        {
          id: 'e1',
          objectType: 'event',
          updatedAt: '2026-01-01T00:00:00Z',
        } as PoolObject,
      ],
      { scope: Scope.workspace('ws-1') }
    )
    vi.mocked(clearAll).mockClear()
    localStorage.setItem('current_workspace_id', 'ws-2')

    await teardownSession({ keepStorage: true })

    expect(localStorage.getItem('current_workspace_id')).toBe('ws-2')

    expect(pool.get('event', 'e1')).toBeUndefined()
    expect(queue.$reset).toHaveBeenCalledOnce()
    expect(queue.reset).not.toHaveBeenCalled()
    expect(clearAll).not.toHaveBeenCalled()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-2')
  })
})
