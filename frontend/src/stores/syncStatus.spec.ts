import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { Scope } from '@/api/scope'
import * as fc from 'fast-check'

const ws = vi.hoisted(() => ({
  state: 'authenticated',
  roundTripMs: 100 as number | null,
  lastContactAt: 0 as number | null,
  hasSynced: true,
  isAllCaughtUp: true,
  possiblyStale: false,
  reconnect: vi.fn(),
  rebuildFromServer: vi.fn(),
  cursorEntries: vi.fn(() => [['workspace:ws-1', 'cursor-1']]),
  getClientId: vi.fn(() => 'client-1' as string | null),
  syncProblems: [] as unknown[],
  caughtUpScopes: ['workspace:ws-1', 'personal'] as string[],
  gitSha: 'abc123' as string | null,
  userId: 'me' as string | null,
  changedBy: {} as Record<string, { userId: string; at: number }>,
  connectionHistory: [] as { at: number; event: string; cause: string }[],
  overwrites: 0,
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
  corrections: 0,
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
    atRisk: false,
    lost: false,
  })),
}))
vi.mock('@/api/storageHealth', () => storage)

const poolDb = vi.hoisted(() => ({ clearAll: vi.fn(async () => {}) }))
vi.mock('@/api/poolDb', () => poolDb)

const toasts = vi.hoisted(() => ({ showError: vi.fn() }))
const reporter = vi.hoisted(() => ({ reportSyncEvent: vi.fn() }))
vi.mock('@/api/syncReporter', () => reporter)
vi.mock('./notifications', () => ({ useNotificationsStore: () => toasts }))

import { queueClosed } from '@/api/storageClosed'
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
    socket.isAllCaughtUp = true
    socket.possiblyStale = false
    socket.syncProblems = []
    socket.caughtUpScopes = ['workspace:ws-1', 'personal']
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

    it('says a change waits for the network only while it does, without the hold', async () => {
      const status = useSyncStatusStore()
      const socket = useWebSocketStore()
      const queue = useCommandQueueStore()

      socket.state = 'disconnected'
      await nextTick()
      expect(status.waitingForNetwork).toBe(true)

      socket.state = 'authenticated'
      await nextTick()
      expect(status.waitingForNetwork).toBe(false)
      expect(status.connection).toBe('offline')

      queue.retryScheduled = true
      await nextTick()
      expect(status.waitingForNetwork).toBe(true)

      queue.retryScheduled = false
      socket.roundTripMs = 5_000
      await nextTick()
      expect(status.waitingForNetwork).toBe(false)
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

    it('[SYNC-G-1002] is connected at the slow threshold and without a measurement', async () => {
      const status = useSyncStatusStore()
      const socket = useWebSocketStore()
      socket.roundTripMs = 3_000
      await nextTick()
      expect(status.connection).toBe('connected')

      socket.roundTripMs = null
      await nextTick()
      expect(status.connection).toBe('connected')
    })

    async function degradeAndRecover(): Promise<void> {
      const socket = useWebSocketStore()
      socket.roundTripMs = 5_000
      await nextTick()
      socket.roundTripMs = 100
      await nextTick()
    }

    it('[SYNC-G-1010] starts the hold again when it degrades during one', async () => {
      const status = useSyncStatusStore()
      await degradeAndRecover()
      await vi.advanceTimersByTimeAsync(5_000)
      useWebSocketStore().roundTripMs = 5_000
      await nextTick()
      await vi.advanceTimersByTimeAsync(1_000)
      useWebSocketStore().roundTripMs = 100
      await nextTick()

      // A flap, so this hold lasts 20 seconds
      await vi.advanceTimersByTimeAsync(19_000)
      expect(status.connection).toBe('degraded')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(status.connection).toBe('connected')
    })

    it('[SYNC-G-1010] holds for the usual time again after five calm minutes', async () => {
      const status = useSyncStatusStore()
      await degradeAndRecover()
      await vi.advanceTimersByTimeAsync(10_000)
      await degradeAndRecover()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(status.connection).toBe('connected')

      // Five minutes after the last degradation, to the millisecond
      await vi.advanceTimersByTimeAsync(5 * 60_000 - 20_000)
      await degradeAndRecover()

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

    it('shows queued work while offline', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().pendingCount = 1
      useWebSocketStore().state = 'disconnected'
      await nextTick()

      expect(status.showPendingPill).toBe(true)
    })

    it('[SYNC-G-601] shows a failed change, even with nothing pending', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().rejections = [{ id: 'r' }]
      await nextTick()

      expect(status.showPendingPill).toBe(true)
    })

    it('[SYNC-G-110] shows a stuck change while online', async () => {
      const status = useSyncStatusStore()
      const commands = useCommandQueueStore()
      commands.pendingCount = 2
      commands.pendingList = [{ stuck: false }, { stuck: true }]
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

    it.each([
      ['queued', { pendingCount: 1 }],
      ['awaiting confirmation', { awaitingCount: 1 }],
    ])('has pending changes while one is %s', async (_what, counts) => {
      const status = useSyncStatusStore()
      Object.assign(useCommandQueueStore(), counts)
      await nextTick()

      expect(status.hasPendingChanges).toBe(true)
    })

    it('tells per data set whether what is shown may be out of date', async () => {
      const status = useSyncStatusStore()
      useWebSocketStore().syncProblems = [
        { scope: 'personal', objectType: 'notification', id: 'n-1' },
        { scope: 'workspace:ws-3', objectType: 'event', id: 'e-1' },
      ]
      await nextTick()

      expect(status.outOfDate(Scope.workspace('ws-1'))).toBe(false)
      expect(status.outOfDate(Scope.workspace('ws-2'))).toBe(true)
      expect(status.outOfDate(Scope.personal())).toBe(true)

      useWebSocketStore().state = 'disconnected'
      await nextTick()

      expect(status.outOfDate(Scope.workspace('ws-1'))).toBe(true)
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

    it('does not hold the moment the socket drops', () => {
      const status = useSyncStatusStore()

      useWebSocketStore().state = 'disconnected'

      expect(status.everythingSaved).toBe(false)
    })

    it('does not hold while another workspace is still loading', () => {
      const status = useSyncStatusStore()

      useWebSocketStore().isAllCaughtUp = false

      expect(status.everythingSaved).toBe(false)
      expect(status.possiblyOutOfDate).toBe(false)
      expect(status.stillDownloading).toBe(true)
    })

    it('says one thing at a time', () => {
      const status = useSyncStatusStore()
      const socket = useWebSocketStore()
      expect(status.stillDownloading).toBe(false)

      socket.isAllCaughtUp = false
      socket.hasSynced = false
      expect(status.possiblyOutOfDate).toBe(true)
      expect(status.stillDownloading).toBe(false)
    })

    it('can be waited for when it already holds', async () => {
      await expect(
        useSyncStatusStore().waitUntilSaved()
      ).resolves.toBeUndefined()
    })

    it('is waited for until it holds', async () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().pendingCount = 1
      await nextTick()
      let resolved = false

      void status.waitUntilSaved().then(() => (resolved = true))
      await vi.advanceTimersByTimeAsync(0)

      expect(resolved).toBe(false)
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

  describe('[SYNC-G-806] [SYNC-G-1104] diagnostics', () => {
    it('describes the sync state, with the ids that trace each command, without the content of changes', () => {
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
          mutationId: 7,
        },
      ]
      useCommandQueueStore().rejections = [
        {
          id: 'r',
          mutationId: 5,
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
        appVersion: 'development',
        cursors: { 'workspace:ws-1': 'cursor-1' },
        clientId: 'client-1',
        pending: [
          {
            id: 'a',
            method: 'PUT',
            state: 'queued',
            attempts: 2,
            mutationId: 7,
          },
        ],
        rejections: [{ id: 'r', reason: 'Too large', mutationId: 5 }],
      })
      expect(JSON.stringify(snapshot)).not.toContain('secret')
    })
  })

  describe('[SYNC-G-806] diagnostics of any sync state', () => {
    // Content a user typed, which no snapshot may carry
    const SECRET = 'typed-by-the-user'
    const idArb = fc.uuid()
    const methodArb = fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE')
    const pendingArb = fc.record({
      id: idArb,
      label: fc.constant(SECRET),
      method: methodArb,
      path: idArb.map((id) => `/task-lists/${id}`),
      state: fc.constantFrom('queued', 'sent', 'awaiting'),
      attempts: fc.nat({ max: 20 }),
      stuck: fc.boolean(),
      held: fc.boolean(),
      mutationId: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
      body: fc.constant({ name: SECRET }),
    })
    const rejectionArb = fc.record({
      id: idArb,
      label: fc.constant(SECRET),
      reason: fc.constantFrom('Too large', 'Not found'),
      method: methodArb,
      path: idArb.map((id) => `/events/${id}`),
      body: fc.constant({ description: SECRET }),
      mutationId: fc.option(fc.nat({ max: 1000 }), { nil: undefined }),
      rejectedAt: fc.nat(),
    })
    const stateArb = fc.record({
      pending: fc.array(pendingArb, { maxLength: 6 }),
      rejections: fc.array(rejectionArb, { maxLength: 4 }),
      awaiting: fc.nat({ max: 6 }),
      cursors: fc.array(fc.tuple(idArb.map(Scope.workspace), fc.string()), {
        maxLength: 3,
      }),
      problems: fc.array(
        fc.record({
          scope: idArb.map(Scope.workspace),
          objectType: fc.constantFrom('event', 'hologram'),
          id: idArb,
          error: fc.constant('apply failed'),
        }),
        { maxLength: 3 }
      ),
      clientId: fc.option(idArb, { nil: null }),
      connectionHistory: fc.array(
        fc.record({
          at: fc.nat(),
          event: fc.constantFrom(
            'connecting',
            'connected',
            'disconnected',
            'stalled'
          ),
          cause: fc.constantFrom(
            'connect',
            'authenticated',
            'closed 1006',
            'no pong'
          ),
        }),
        { maxLength: 5 }
      ),
      corrections: fc.nat({ max: 50 }),
      overwrites: fc.nat({ max: 50 }),
    })

    it('[SYNC-G-806 property] traces every queued, rejected and unapplied change and every cursor, without what the user typed', async () => {
      await fc.assert(
        fc.property(stateArb, (state) => {
          setActivePinia(createPinia())
          const socket = useWebSocketStore()
          const commands = useCommandQueueStore()
          commands.pendingList = state.pending
          commands.rejections = state.rejections
          commands.awaitingCount = state.awaiting
          socket.syncProblems = state.problems
          socket.cursorEntries.mockReturnValueOnce(state.cursors)
          socket.getClientId.mockReturnValueOnce(state.clientId)
          socket.connectionHistory = state.connectionHistory
          socket.overwrites = state.overwrites
          pool.corrections = state.corrections

          const snapshot = useSyncStatusStore().diagnostics()

          expect(snapshot.pending).toEqual(
            state.pending.map((c) => ({
              id: c.id,
              method: c.method,
              path: c.path,
              state: c.state,
              attempts: c.attempts,
              stuck: c.stuck,
              mutationId: c.mutationId,
            }))
          )
          expect(snapshot.rejections).toEqual(
            state.rejections.map((r) => ({
              id: r.id,
              method: r.method,
              path: r.path,
              reason: r.reason,
              rejectedAt: r.rejectedAt,
              mutationId: r.mutationId,
            }))
          )
          expect(snapshot.awaitingConfirmation).toBe(state.awaiting)
          expect(snapshot.cursors).toEqual(Object.fromEntries(state.cursors))
          expect(snapshot.problems).toEqual(state.problems)
          expect(snapshot.clientId).toBe(state.clientId)
          expect(snapshot.connectionHistory).toEqual(state.connectionHistory)
          expect(snapshot.counts).toEqual({
            corrections: state.corrections,
            overwrites: state.overwrites,
            rejections: state.rejections.length,
          })
          expect(JSON.stringify(snapshot)).not.toContain(SECRET)
        })
      )
    }, 30_000)
  })

  describe('[SYNC-G-804] repair', () => {
    it('discards the local copy and rebuilds it from the server, keeping the queue', async () => {
      await useSyncStatusStore().repair()

      expect(poolDb.clearAll).toHaveBeenCalled()
      expect(useWebSocketStore().rebuildFromServer).toHaveBeenCalled()
      expect(useCommandQueueStore().processQueue).not.toHaveBeenCalled()
    })
  })

  describe('[SYNC-G-105] storage', () => {
    it('says when offline changes are at risk', async () => {
      storage.checkStorage.mockResolvedValueOnce({
        atRisk: true,
        lost: false,
      })
      const status = useSyncStatusStore()

      await status.checkStorage()

      expect(status.storageAtRisk).toBe(true)
      expect(toasts.showError).not.toHaveBeenCalled()
    })

    it('says so when the storage closed after the check', async () => {
      const status = useSyncStatusStore()
      queueClosed.value = true
      await nextTick()

      expect(status.storageAtRisk).toBe(true)
      expect(status.diagnostics().storageAtRisk).toBe(true)

      queueClosed.value = false
    })

    it('still says so once a new queue replaced the closed one', async () => {
      storage.checkStorage.mockResolvedValueOnce({
        atRisk: true,
        lost: false,
      })
      const status = useSyncStatusStore()
      queueClosed.value = true
      await status.checkStorage()

      queueClosed.value = false
      await nextTick()

      expect(status.storageAtRisk).toBe(true)
    })

    it('assumes storage is safe until checked', () => {
      expect(useSyncStatusStore().storageAtRisk).toBe(false)
    })

    it('tells the user when the device deleted unsent changes', async () => {
      storage.checkStorage.mockResolvedValueOnce({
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

    it('counts a change made the moment the user looked as seen', () => {
      const status = useSyncStatusStore()
      status.markViewed('event', 'evt-1')
      useWebSocketStore().changedBy = {
        'evt-1': { userId: 'them', at: Date.now() },
      }

      expect(status.objectState('event', 'evt-1').changedByOthers).toBe(false)
    })

    it('remembers what the user looked at on this device', () => {
      useSyncStatusStore().markViewed('event', 'evt-1')
      setActivePinia(createPinia())
      useWebSocketStore().changedBy = {
        'evt-1': { userId: 'them', at: Date.now() - 1000 },
      }

      expect(
        useSyncStatusStore().objectState('event', 'evt-1').changedByOthers
      ).toBe(false)
      expect(
        JSON.parse(localStorage.getItem('tayaway_last_viewed') ?? '{}')
      ).toEqual({ 'event:evt-1': Date.now() })
    })

    it('starts afresh when what it remembered is unreadable', () => {
      localStorage.setItem('tayaway_last_viewed', '{not json')
      useWebSocketStore().changedBy = {
        'evt-1': { userId: 'them', at: Date.now() },
      }

      expect(
        useSyncStatusStore().objectState('event', 'evt-1').changedByOthers
      ).toBe(true)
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

    it('says nothing is contested by changes to other objects', () => {
      useCommandQueueStore().pendingList = [
        { objectType: 'choreAssignment', objectId: 'ca-1', contested: false },
        { objectType: 'choreAssignment', objectId: 'ca-2', contested: true },
        { objectType: 'event', objectId: 'ca-1', contested: true },
      ]

      expect(
        useSyncStatusStore().objectState('choreAssignment', 'ca-1').contested
      ).toBe(false)
    })

    it('finds the contested change among others', () => {
      useCommandQueueStore().pendingList = [
        { objectType: 'choreAssignment', objectId: 'ca-2', contested: true },
        { objectType: 'choreAssignment', objectId: 'ca-1', contested: true },
      ]

      expect(
        useSyncStatusStore().objectState('choreAssignment', 'ca-1').contested
      ).toBe(true)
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

    it('tells failed changes apart by type and id', () => {
      const status = useSyncStatusStore()
      useCommandQueueStore().rejections = [
        { id: 'r1', objectType: 'expense', objectId: 'evt-1' },
        { id: 'r2', objectType: 'event', objectId: 'evt-2' },
      ]

      expect(status.objectState('event', 'evt-1').failed).toBe(false)
      expect(status.objectState('event', 'evt-2').failed).toBe(true)
    })

    it('says when the server was last heard from', () => {
      const status = useSyncStatusStore()
      useWebSocketStore().lastContactAt = 1234

      expect(status.lastContactAt).toBe(1234)
    })
  })
})
