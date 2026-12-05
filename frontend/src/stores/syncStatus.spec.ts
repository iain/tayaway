import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

const ws = vi.hoisted(() => ({
  state: 'authenticated',
  roundTripMs: 100 as number | null,
  lastContactAt: 0 as number | null,
  hasSynced: true,
  possiblyStale: false,
  reconnect: vi.fn(),
  rebuildFromServer: vi.fn(),
  cursorEntries: vi.fn(() => [['workspace:ws-1', 'cursor-1']]),
  syncProblems: [] as unknown[],
  gitSha: 'abc123' as string | null,
  userId: 'me' as string | null,
  changedBy: {} as Record<string, { userId: string; at: number }>,
}))
const queue = vi.hoisted(() => ({
  pendingCount: 0,
  awaitingCount: 0,
  retryScheduled: false,
  isProcessing: false,
  rejections: [] as Record<string, unknown>[],
  pendingList: [] as Record<string, unknown>[],
  processQueue: vi.fn(),
}))
const pool = vi.hoisted(() => ({
  hasPending: vi.fn(() => false),
  isTemp: vi.fn(() => false),
}))

vi.mock('./websocket', async () => {
  const { reactive } = await import('vue')
  const store = reactive(ws)
  return { useWebSocketStore: () => store }
})
vi.mock('./commandQueue', async () => {
  const { reactive } = await import('vue')
  const store = reactive(queue)
  return { useCommandQueueStore: () => store }
})
vi.mock('./objectPool', () => ({ useObjectPoolStore: () => pool }))

const storage = vi.hoisted(() => ({
  checkStorage: vi.fn(async () => ({
    persisted: true,
    atRisk: false,
    lost: false,
  })),
}))
vi.mock('@/api/storageHealth', () => storage)

const poolDb = vi.hoisted(() => ({ clearServerData: vi.fn(async () => {}) }))
vi.mock('@/api/poolDb', () => poolDb)

const toasts = vi.hoisted(() => ({ showError: vi.fn() }))
const reporter = vi.hoisted(() => ({ reportSyncEvent: vi.fn() }))
vi.mock('@/api/syncReporter', () => reporter)
vi.mock('./notifications', () => ({ useNotificationsStore: () => toasts }))

import { useSyncStatusStore } from './syncStatus'
import { useWebSocketStore as realWebSocketStore } from './websocket'
import { useCommandQueueStore as realCommandQueueStore } from './commandQueue'

// The mocks above stand in for the stores, with writable fields
const useWebSocketStore = realWebSocketStore as unknown as () => typeof ws
const useCommandQueueStore =
  realCommandQueueStore as unknown as () => typeof queue

describe('syncStatus store', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    const socket = useWebSocketStore()
    socket.state = 'authenticated'
    socket.roundTripMs = 100
    socket.hasSynced = true
    socket.possiblyStale = false
    const commands = useCommandQueueStore()
    commands.pendingCount = 0
    commands.awaitingCount = 0
    commands.retryScheduled = false
    commands.isProcessing = false
    commands.rejections = []
    commands.pendingList = []
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('connection quality', () => {
    it('[SYNC-G-1002] is offline without a working socket', async () => {
      const status = useSyncStatusStore()
      useWebSocketStore().state = 'disconnected'
      await nextTick()

      expect(status.connection).toBe('offline')
    })

    it('[SYNC-G-1002] is degraded when the server answers slowly', async () => {
      const status = useSyncStatusStore()
      useWebSocketStore().roundTripMs = 5_000
      await nextTick()

      expect(status.connection).toBe('degraded')
    })

    it('[SYNC-G-1002] is degraded while requests keep failing on a working socket', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().retryScheduled = true
      await nextTick()

      expect(status.connection).toBe('degraded')
    })

    it('[SYNC-G-1010] returns to connected only after a hold period', async () => {
      const status = useSyncStatusStore()
      useWebSocketStore().roundTripMs = 5_000
      await nextTick()
      useWebSocketStore().roundTripMs = 100
      await nextTick()

      await vi.advanceTimersByTimeAsync(9_000)
      expect(status.connection).toBe('degraded')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(status.connection).toBe('connected')
    })

    it('[SYNC-G-1010] holds longer after repeated degradations', async () => {
      const status = useSyncStatusStore()
      const socket = useWebSocketStore()
      socket.roundTripMs = 5_000
      await nextTick()
      socket.roundTripMs = 100
      await nextTick()
      await vi.advanceTimersByTimeAsync(10_000)
      socket.roundTripMs = 5_000
      await nextTick()
      socket.roundTripMs = 100
      await nextTick()

      await vi.advanceTimersByTimeAsync(10_000)
      expect(status.connection).toBe('degraded')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(status.connection).toBe('connected')
    })

    it('[SYNC-G-1002] retries at once when asked', () => {
      const status = useSyncStatusStore()

      status.retryNow()

      expect(useWebSocketStore().reconnect).toHaveBeenCalled()
      expect(useCommandQueueStore().processQueue).toHaveBeenCalled()
    })
  })

  describe('[SYNC-G-1001] pending changes pill', () => {
    it('stays up between retries instead of hiding and coming back', async () => {
      const status = useSyncStatusStore()
      const commands = useCommandQueueStore()
      commands.pendingCount = 1
      commands.isProcessing = true
      await nextTick()
      expect(status.showPendingPill).toBe(true)

      // The drain failed and the retry isn't armed yet
      commands.isProcessing = false
      await nextTick()
      expect(status.showPendingPill).toBe(true)
    })

    it('stays down for a change sent directly while online', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().pendingCount = 1
      await nextTick()

      expect(status.showPendingPill).toBe(false)
    })

    it('goes once nothing is pending', async () => {
      const status = useSyncStatusStore()
      const commands = useCommandQueueStore()
      commands.pendingCount = 1
      useWebSocketStore().state = 'disconnected'
      await nextTick()
      commands.pendingCount = 0
      await nextTick()

      expect(status.showPendingPill).toBe(false)
    })
  })

  describe('[SYNC-G-1005] freshness', () => {
    it('is up to date when connected and caught up', () => {
      expect(useSyncStatusStore().possiblyOutOfDate).toBe(false)
    })

    it('may be out of date offline, separately from pending changes', async () => {
      const status = useSyncStatusStore()
      useWebSocketStore().state = 'disconnected'
      await nextTick()

      expect(status.possiblyOutOfDate).toBe(true)
      expect(status.hasPendingChanges).toBe(false)
    })

    it('may be out of date when a change could not be applied', async () => {
      const status = useSyncStatusStore()
      useWebSocketStore().possiblyStale = true
      await nextTick()

      expect(status.possiblyOutOfDate).toBe(true)
    })
  })

  describe('[SYNC-G-1009] everything saved', () => {
    it('holds when nothing is pending and everything is downloaded', () => {
      expect(useSyncStatusStore().everythingSaved).toBe(true)
    })

    it('does not hold while a change awaits confirmation', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().awaitingCount = 1
      await nextTick()

      expect(status.everythingSaved).toBe(false)
    })

    it('does not hold while a rejection is unacknowledged', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().rejections = [{ id: 'r' }]
      await nextTick()

      expect(status.everythingSaved).toBe(false)
    })

    it('can be waited for', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().pendingCount = 1
      await nextTick()
      const saved = status.waitUntilSaved()

      useCommandQueueStore().pendingCount = 0

      await expect(saved).resolves.toBeUndefined()
    })
  })

  describe('[SYNC-G-806] diagnostics', () => {
    it('describes the sync state without the content of changes', () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().pendingList = [
        {
          id: 'a',
          label: 'event',
          method: 'PUT',
          path: '/api/events/1',
          state: 'queued',
          attempts: 2,
          stuck: false,
          held: false,
        },
      ]
      useCommandQueueStore().rejections = [
        {
          id: 'r',
          label: 'expense',
          reason: 'Too large',
          method: 'POST',
          path: '/api/expenses',
          body: { description: 'secret' },
          rejectedAt: 1,
        },
      ]

      const snapshot = status.diagnostics()

      expect(snapshot).toMatchObject({
        connection: 'connected',
        gitSha: 'abc123',
        cursors: { 'workspace:ws-1': 'cursor-1' },
        pending: [{ id: 'a', method: 'PUT', state: 'queued', attempts: 2 }],
        rejections: [{ id: 'r', reason: 'Too large' }],
      })
      expect(JSON.stringify(snapshot)).not.toContain('secret')
    })
  })

  describe('[SYNC-G-804] repair', () => {
    it('discards the local copy and rebuilds it from the server, keeping the queue', async () => {
      await useSyncStatusStore().repair()

      expect(poolDb.clearServerData).toHaveBeenCalled()
      expect(useWebSocketStore().rebuildFromServer).toHaveBeenCalled()
      expect(useCommandQueueStore().processQueue).not.toHaveBeenCalled()
    })
  })

  describe('[SYNC-G-105] storage', () => {
    it('says when offline changes are at risk', async () => {
      storage.checkStorage.mockResolvedValueOnce({
        persisted: false,
        atRisk: true,
        lost: false,
      })
      const status = useSyncStatusStore()

      await status.checkStorage()

      expect(status.storageAtRisk).toBe(true)
    })

    it('tells the user when the device deleted unsent changes', async () => {
      storage.checkStorage.mockResolvedValueOnce({
        persisted: true,
        atRisk: false,
        lost: true,
      })

      await useSyncStatusStore().checkStorage()

      expect(toasts.showError).toHaveBeenCalledWith(
        "This device deleted the app's stored data, so changes made here that hadn't been sent may be lost."
      )
      expect(reporter.reportSyncEvent).toHaveBeenCalledWith('storage_lost', {})
    })
  })

  describe('[SYNC-G-1001] changed by someone else', () => {
    beforeEach(() => localStorage.clear())

    it('says an object changed since the user last looked, and by whom', () => {
      const status = useSyncStatusStore()
      useWebSocketStore().changedBy = {
        'evt-1': { userId: 'them', at: Date.now() },
      }

      expect(status.objectState('event', 'evt-1')).toMatchObject({
        changedByOthers: true,
        changedBy: 'them',
      })
    })

    it('forgets it once the user has looked', () => {
      const status = useSyncStatusStore()
      useWebSocketStore().changedBy = {
        'evt-1': { userId: 'them', at: Date.now() - 1000 },
      }

      status.markViewed('event', 'evt-1')

      expect(status.objectState('event', 'evt-1').changedByOthers).toBe(false)
    })

    it("doesn't count the user's own changes", () => {
      const status = useSyncStatusStore()
      useWebSocketStore().changedBy = {
        'evt-1': { userId: 'me', at: Date.now() },
      }

      expect(status.objectState('event', 'evt-1').changedByOthers).toBe(false)
    })
  })

  describe('[SYNC-G-508] contested', () => {
    it('says a change to an object is not certain until confirmed', () => {
      useCommandQueueStore().pendingList = [
        {
          id: 'c',
          objectType: 'choreAssignment',
          objectId: 'ca-1',
          contested: true,
        },
      ]

      expect(
        useSyncStatusStore().objectState('choreAssignment', 'ca-1').contested
      ).toBe(true)
      useCommandQueueStore().pendingList = []
    })
  })

  describe('[SYNC-G-1001] per object', () => {
    it('says whether an object has pending changes or a failed one', () => {
      const status = useSyncStatusStore()
      pool.hasPending.mockReturnValueOnce(true)
      useCommandQueueStore().rejections = [
        { id: 'r', objectType: 'event', objectId: 'evt-2' },
      ]

      expect(status.objectState('event', 'evt-1')).toMatchObject({
        pending: true,
        failed: false,
      })
      expect(status.objectState('event', 'evt-2')).toMatchObject({
        pending: false,
        failed: true,
      })
    })
  })
})
