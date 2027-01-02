import { Scope } from '@/api/scope'
import {
  describe,
  it,
  expect,
  beforeEach,
  vi,
  afterEach,
  onTestFinished,
} from 'vitest'
import { createPinia, getStores, setActivePinia, type Pinia } from 'pinia'
import { useObjectPoolStore, type PoolChange } from './objectPool'
import {
  makeEvent,
  makeAttendance,
  makeExpense,
  makeSettlement,
  makeSettlementTransfer,
  makeChoreRoster,
  makeChore,
  makeChoreAssignment,
  makeDatePoll,
  makeDateRange,
  makeVote,
  makeWorkspace,
  makeNotification,
  makeTaskList,
} from '@/test/factories'
import { checksumOf } from '@/api/checksum'
import { STORAGE_NAMES } from '@/api/storageNames'
import * as fc from 'fast-check'

// ---- WebSocket mock --------------------------------------------------------

type MockSocket = {
  url: string
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  send: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  readyState: number
}

let lastSocket: MockSocket

function installWebSocketMock() {
  // Must use a real constructor function — vi.fn().mockImplementation does not
  // work correctly as a `new` target in jsdom.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MockWebSocket = function (this: any, url: string) {
    this.url = url
    this.onopen = null
    this.onmessage = null
    this.onclose = null
    this.onerror = null
    this.send = vi.fn()
    this.close = vi.fn()
    this.readyState = 1 // OPEN
    lastSocket = this as MockSocket
  } as unknown as typeof WebSocket
  ;(MockWebSocket as unknown as { OPEN: number }).OPEN = 1

  Object.defineProperty(window, 'WebSocket', {
    value: MockWebSocket,
    writable: true,
    configurable: true,
  })
}

// ---- Fresh stores ----------------------------------------------------------

// Every pinia the running test started: property tests start many.
// A store left connected keeps its real ping and pong timers, and once those
// run out it reconnects in the middle of a later test and replaces
// `lastSocket`.
const startedPinias: Pinia[] = []

function startFreshPinia(): void {
  const pinia = createPinia()
  startedPinias.push(pinia)
  setActivePinia(pinia)
}

// Runs after each describe's own afterEach, so with real timers back in place
afterEach(() => {
  for (const pinia of startedPinias.splice(0)) {
    getStores(pinia)
      .find((store) => store.$id === 'websocket')
      ?.disconnect()
  }
})

// hoisted so the vi.mock factory below can reference it
const registerSWMocks = vi.hoisted(() => ({
  checkForServiceWorkerUpdate: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  rawApi: {
    post: vi
      .fn()
      .mockResolvedValue({ data: { ticket: 'test-ticket' }, status: 200 }),
  },
}))

const authMocks = vi.hoisted(() => ({
  currentUserId: null as string | null,
  checkSession: vi.fn(),
}))

vi.mock('./auth', () => ({
  useAuthStore: vi.fn(() => ({
    isAuthenticated: true,
    currentUserId: authMocks.currentUserId,
    checkSession: authMocks.checkSession,
    $reset: vi.fn(),
  })),
}))

const restartMocks = vi.hoisted(() => ({ restartPage: vi.fn() }))

vi.mock('@/api/restartPage', () => restartMocks)

// Remembers losses as the real store does, since a loss is told only once
const losses = vi.hoisted(() => {
  const ids = new Set<string>()
  const dropped = new Set<string>()
  return {
    ids,
    dropped,
    markLost: vi.fn((id: string) => {
      const isNews = !ids.has(id)
      ids.add(id)
      return isNews
    }),
    markDropped: (id: string) => void dropped.add(id),
    markRegained: vi.fn((id: string) => {
      ids.delete(id)
      dropped.delete(id)
    }),
    isYours: (id: string) => !ids.has(id) && !dropped.has(id),
  }
})
beforeEach(() => {
  losses.ids.clear()
  losses.dropped.clear()
})

vi.mock('./workspace', () => ({
  useWorkspaceStore: vi.fn(() => ({
    currentWorkspaceId: 'ws-1',
    initialize: vi.fn(),
    markLost: losses.markLost,
    markDropped: losses.markDropped,
    markRegained: losses.markRegained,
    isYours: losses.isYours,
  })),
}))

const queue = vi.hoisted(() => ({
  processQueue: vi.fn(),
  reportBacklog: vi.fn(async () => {}),
  showWaiting: vi.fn(async () => {}),
}))
vi.mock('./commandQueue', () => ({
  useCommandQueueStore: vi.fn(() => queue),
}))

vi.mock('@/api/swUpdate', () => ({
  checkForServiceWorkerUpdate: registerSWMocks.checkForServiceWorkerUpdate,
}))

const updateRequiredMocks = vi.hoisted(() => ({
  handleUpdateRequired: vi.fn(),
}))

vi.mock('@/api/updateRequired', () => ({
  handleUpdateRequired: updateRequiredMocks.handleUpdateRequired,
  updateRequired: { value: false },
}))

const reporter = vi.hoisted(() => ({
  reportSyncEvent: vi.fn(),
  flushSyncReports: vi.fn(async () => {}),
}))
vi.mock('@/api/syncReporter', () => reporter)

const sessionExpired = vi.hoisted(() => ({ handleSessionExpired: vi.fn() }))
vi.mock('@/api/sessionExpired', () => sessionExpired)

vi.mock('@/router', () => ({
  default: { push: vi.fn() },
}))

// ---- Helpers ---------------------------------------------------------------

/** Deliver a pull message that deletes one object from the workspace in view. */
function sendDelete(objectType: string, id: string): void {
  lastSocket.onmessage!({
    data: JSON.stringify({
      type: 'sync',
      scope: 'workspace:ws-1',
      from: 'c0',
      to: 'cursor-1',
      reset: false,
      syncedAt: '2026-07-12T10:00:00.000Z',
      objects: [],
      deleted: [{ objectType, id }],
    }),
  } as MessageEvent)
}

// ---- Online event listener lifecycle tests ---------------------------------

describe('useWebSocketStore — online listener lifecycle', () => {
  let addSpy: ReturnType<typeof vi.spyOn>
  let removeSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    addSpy = vi.spyOn(window, 'addEventListener')
    removeSpy = vi.spyOn(window, 'removeEventListener')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('does not register the online listener before connect()', async () => {
    await import('./websocket')

    const onlineCalls = addSpy.mock.calls.filter(
      ([type]: [string]) => type === 'online'
    )
    expect(onlineCalls).toHaveLength(0)
  })

  it('registers the online listener when connect() is called', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    const onlineCalls = addSpy.mock.calls.filter(
      ([type]: [string]) => type === 'online'
    )
    expect(onlineCalls).toHaveLength(1)
    expect(typeof onlineCalls[0][1]).toBe('function')
  })

  it('removes the online listener when disconnect() is called', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    // connect() calls removeEventListener('online') once (idempotent guard)
    // before addEventListener, so clear the spy to isolate disconnect()'s call.
    removeSpy.mockClear()

    store.disconnect()

    const removedOnlineCalls = removeSpy.mock.calls.filter(
      ([type]: [string]) => type === 'online'
    )
    expect(removedOnlineCalls).toHaveLength(1)
    // The same function reference is used for add and remove
    expect(removedOnlineCalls[0][1]).toBe(
      addSpy.mock.calls.filter(([type]: [string]) => type === 'online')[0][1]
    )
  })

  it('does not trigger reconnect when online fires after disconnect()', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    const socket = lastSocket
    store.disconnect()

    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)

    expect(store.state).toBe('disconnected')
    expect(lastSocket).toBe(socket)
  })
})

// ---- Connection logging tests ----------------------------------------------

describe('useWebSocketStore — connection logging', () => {
  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('logs info on open, without the ticket', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    lastSocket.onopen!(new Event('open'))

    expect(console.info).toHaveBeenCalledWith(
      '[WebSocket] Connected to',
      expect.stringContaining('ticket=<redacted>')
    )
    const logged = vi.mocked(console.info).mock.calls.flat().join(' ')
    expect(logged).not.toContain('test-ticket')
  })

  it('logs warn when no ticket can be fetched', async () => {
    const { rawApi } = await import('@/api/client')
    const error = new Error('Network error')
    vi.mocked(rawApi.post).mockRejectedValueOnce(error)
    const { useWebSocketStore } = await import('./websocket')

    await useWebSocketStore().connect()

    expect(console.warn).toHaveBeenCalledWith(
      '[WebSocket] Ticket fetch failed',
      error
    )
  })

  // Whether the session ended is found out, and reported, elsewhere
  it("doesn't log a 401 as a failed ticket fetch", async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce({ status: 401 })
    const { useWebSocketStore } = await import('./websocket')

    await useWebSocketStore().connect()

    expect(console.warn).not.toHaveBeenCalled()
  })

  it('logs warn on error', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    const errorEvent = new Event('error')
    lastSocket.onerror!(errorEvent)

    expect(console.warn).toHaveBeenCalledWith('[WebSocket] Error', errorEvent)
  })

  it('logs warn on close with code and reason', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    const closeEvent = new CloseEvent('close', {
      code: 1006,
      reason: 'Network error',
    })
    lastSocket.onclose!(closeEvent)

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('code: 1006')
    )
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('reason: Network error')
    )
  })

  it('shows "(none)" when close reason is empty', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    const closeEvent = new CloseEvent('close', { code: 1001 })
    lastSocket.onclose!(closeEvent)

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('reason: (none)')
    )
  })

  it('includes the reconnect attempt when a connection closes and when the next is scheduled', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    const closeEvent = new CloseEvent('close', { code: 1001 })
    lastSocket.onclose!(closeEvent)

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('reconnect attempt: 1')
    )
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('Reconnect attempt 1 scheduled in')
    )
  })
})

describe('useWebSocketStore — reconnect spread', () => {
  beforeEach(() => {
    installWebSocketMock()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  // How long a client waits before its sixth reconnect attempt.
  async function sixthReconnectDelay(random: number): Promise<number> {
    startFreshPinia()
    vi.spyOn(Math, 'random').mockReturnValue(random)
    const { useWebSocketStore } = await import('./websocket')
    await useWebSocketStore().connect()

    let delay = 0
    for (let attempt = 1; attempt <= 6; attempt++) {
      const failed = lastSocket
      failed.onclose!(new CloseEvent('close', { code: 1006 }))
      delay = 0
      while (lastSocket === failed && delay < 120_000) {
        await vi.advanceTimersByTimeAsync(100)
        delay += 100
      }
    }
    useWebSocketStore().disconnect()
    vi.resetModules()
    return delay
  }

  // After a deploy every client loses its socket at once; capped backoff
  // alone would bring them all back in the same second.
  it('[SYNC-G-1108] spreads reconnects over a large part of the backoff', async () => {
    const earliest = await sixthReconnectDelay(0)
    const latest = await sixthReconnectDelay(0.999)

    expect(latest - earliest).toBeGreaterThanOrEqual(latest / 2)
  })
})

// ---- Cascade delete tests --------------------------------------------------

describe('[SYNC-G-303] websocket store — cascade delete', () => {
  beforeEach(async () => {
    installWebSocketMock()
    startFreshPinia()

    // Connect so the socket's onmessage handler is set up
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    store.restoreScope({ scope: Scope.workspace('ws-1'), cursor: 'c0' })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('deleting an event cascades to attendance', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent(), makeAttendance()], {
      scope: Scope.workspace('test'),
    })

    sendDelete('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('attendance', 'att-1')).toBeUndefined()
  })

  it('deleting an event cascades to expense', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent(), makeExpense()], {
      scope: Scope.workspace('test'),
    })

    sendDelete('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('expense', 'exp-1')).toBeUndefined()
  })

  it('deleting an event cascades to settlement and its transfers', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeEvent(), makeSettlement(), makeSettlementTransfer()],
      { scope: Scope.workspace('test') }
    )

    sendDelete('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('settlement', 'settle-1')).toBeUndefined()
    expect(pool.get('settlementTransfer', 'transfer-1')).toBeUndefined()
  })

  it('deleting an event cascades to choreRoster, chore, and choreAssignment', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeEvent(), makeChoreRoster(), makeChore(), makeChoreAssignment()],
      { scope: Scope.workspace('test') }
    )

    sendDelete('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('choreRoster', 'roster-1')).toBeUndefined()
    expect(pool.get('chore', 'chore-1')).toBeUndefined()
    expect(pool.get('choreAssignment', 'assign-1')).toBeUndefined()
  })

  it('deleting a settlement cascades to settlementTransfer', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeSettlement(), makeSettlementTransfer()], {
      scope: Scope.workspace('test'),
    })

    sendDelete('settlement', 'settle-1')

    expect(pool.get('settlement', 'settle-1')).toBeUndefined()
    expect(pool.get('settlementTransfer', 'transfer-1')).toBeUndefined()
  })

  it('deleting a choreRoster cascades to chore and choreAssignment', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeChoreRoster(), makeChore(), makeChoreAssignment()],
      { scope: Scope.workspace('test') }
    )

    sendDelete('choreRoster', 'roster-1')

    expect(pool.get('choreRoster', 'roster-1')).toBeUndefined()
    expect(pool.get('chore', 'chore-1')).toBeUndefined()
    expect(pool.get('choreAssignment', 'assign-1')).toBeUndefined()
  })

  it('deleting a chore cascades to choreAssignment', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeChore(), makeChoreAssignment()], {
      scope: Scope.workspace('test'),
    })

    sendDelete('chore', 'chore-1')

    expect(pool.get('chore', 'chore-1')).toBeUndefined()
    expect(pool.get('choreAssignment', 'assign-1')).toBeUndefined()
  })

  it('only removes children that belong to the deleted parent', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [
        makeEvent({ id: 'evt-1' }),
        makeEvent({ id: 'evt-2' }),
        makeAttendance({ id: 'att-1', eventId: 'evt-1' }),
        makeAttendance({ id: 'att-2', eventId: 'evt-2' }),
      ],
      { scope: Scope.workspace('test') }
    )

    sendDelete('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('attendance', 'att-1')).toBeUndefined()
    expect(pool.get('event', 'evt-2')).toBeDefined()
    expect(pool.get('attendance', 'att-2')).toBeDefined()
  })

  it('handles cascade delete when there are no children', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })

    expect(() => sendDelete('event', 'evt-1')).not.toThrow()
    expect(pool.get('event', 'evt-1')).toBeUndefined()
  })

  it('increments the pool version only once per type when cascading many deletions', () => {
    const pool = useObjectPoolStore()

    // Build: 1 event → 1 datePoll → 1 dateRange → 3 votes (6 total objects)
    pool.importObjects(
      [
        makeEvent(),
        makeDatePoll(),
        makeDateRange(),
        makeVote({ id: 'vote-1', dateRangeId: 'dr-1' }),
        makeVote({ id: 'vote-2', dateRangeId: 'dr-1' }),
        makeVote({ id: 'vote-3', dateRangeId: 'dr-1' }),
      ],
      { scope: Scope.workspace('test') }
    )

    const voteVersionBefore = pool.getVersion('vote')
    // Type not involved should not change
    const taskItemVersionBefore = pool.getVersion('taskItem')

    sendDelete('event', 'evt-1')

    // All objects removed
    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('datePoll', 'poll-1')).toBeUndefined()
    expect(pool.get('dateRange', 'dr-1')).toBeUndefined()
    expect(pool.get('vote', 'vote-1')).toBeUndefined()
    expect(pool.get('vote', 'vote-2')).toBeUndefined()
    expect(pool.get('vote', 'vote-3')).toBeUndefined()

    // vote type version bumped only once despite 3 votes being deleted
    expect(pool.getVersion('vote')).toBe(voteVersionBefore + 1)
    // Unaffected types must not be bumped
    expect(pool.getVersion('taskItem')).toBe(taskItemVersionBefore)
  })
})

describe('useWebSocketStore — authentication', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let store: any

  beforeEach(async () => {
    installWebSocketMock()
    startFreshPinia()
    const { useWebSocketStore } = await import('./websocket')
    store = useWebSocketStore()
    await store.connect()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('flips hasSynced on authentication when the user has no workspaces', async () => {
    const { useWorkspaceStore } = await import('./workspace')
    const original = vi.mocked(useWorkspaceStore).getMockImplementation()!
    onTestFinished(() => {
      vi.mocked(useWorkspaceStore).mockImplementation(original)
    })
    vi.mocked(useWorkspaceStore).mockReturnValue({
      currentWorkspaceId: null,
      initialize: vi.fn(),
    } as unknown as ReturnType<typeof useWorkspaceStore>)
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: [],
      }),
    } as MessageEvent)

    expect(store.hasSynced).toBe(true)
  })
})

// ---- pulling scopes (protocol 3) ---------------------------------------------

describe('useWebSocketStore — pulling scopes', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let store: any

  beforeEach(async () => {
    installWebSocketMock()
    startFreshPinia()
    const { useWebSocketStore } = await import('./websocket')
    store = useWebSocketStore()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  function receive(message: Record<string, unknown>): void {
    lastSocket.onmessage!({ data: JSON.stringify(message) } as MessageEvent)
  }

  function authenticate(): void {
    receive({ type: 'authenticated', userId: 'u1', workspaceIds: ['ws-1'] })
  }

  function sent(type: string): Record<string, unknown>[] {
    return lastSocket.send.mock.calls
      .map((c: unknown[]) => JSON.parse(c[0] as string))
      .filter((m: { type: string }) => m.type === type)
  }

  function syncMessage(overrides: Record<string, unknown>) {
    return {
      type: 'sync',
      scope: 'workspace:ws-1',
      from: null,
      to: 'c1',
      reset: true,
      syncedAt: '2026-07-12T10:00:00.000Z',
      objects: [],
      deleted: [],
      mutations: [],
      ...overrides,
    }
  }

  // Cursors that look like a number, a time or JSON, so code that read one
  // would act on it
  const cursorArb = fc.oneof(
    fc.string({ minLength: 1 }),
    fc.integer().map(String),
    fc.date({ noInvalidDate: true }).map((date) => date.toISOString()),
    fc.json().filter((json) => json.length > 0)
  )

  it('[SYNC-G-318 property] sends back any cursor unchanged, and applies a message only when it follows on from the cursor held', async () => {
    await store.connect()
    authenticate()
    await fc.assert(
      fc.property(
        cursorArb,
        fc.option(cursorArb),
        cursorArb,
        async (held, otherFrom, next) => {
          const from = otherFrom ?? held
          receive(syncMessage({ reset: true, to: held, objects: [] }))
          lastSocket.send.mockClear()

          receive(
            syncMessage({
              reset: false,
              from,
              to: next,
              objects: [makeEvent({ id: 'evt-1', workspaceId: 'ws-1' })],
            })
          )
          store.pullScope('workspace:ws-1')

          const applied =
            useObjectPoolStore().get('event', 'evt-1') !== undefined
          const pulls = sent('pull').map((pull) => pull.cursor)
          if (from === held) {
            expect(applied).toBe(true)
            expect(pulls.at(-1)).toBe(next)
          } else {
            expect(applied).toBe(false)
            expect(pulls.every((cursor) => cursor === held)).toBe(true)
          }
        }
      ),
      { numRuns: 200 }
    )
  }, 30_000)

  describe('when the session is of another user than the page shows', () => {
    beforeEach(async () => {
      vi.useFakeTimers()
      authMocks.currentUserId = 'u2'
      await store.connect()
    })

    afterEach(() => {
      authMocks.currentUserId = null
      restartMocks.restartPage.mockClear()
      authMocks.checkSession.mockClear()
      localStorage.clear()
    })

    it('[SYNC-G-106] starts the page again once another tab finished signing in', () => {
      localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'u1')

      authenticate()

      expect(restartMocks.restartPage).toHaveBeenCalledOnce()
      expect(sent('pull')).toEqual([])
      expect(store.state).toBe('disconnected')
    })

    // Reloading now would break off a sign-in on this page, whose link works
    // only once, or start with the previous user's data
    it('[SYNC-G-106] connects again later while the sign-in is still going on', async () => {
      localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'u2')
      const refused = lastSocket

      authenticate()

      expect(restartMocks.restartPage).not.toHaveBeenCalled()
      expect(sent('pull')).toEqual([])
      expect(store.state).toBe('disconnected')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(lastSocket).not.toBe(refused)
      expect(authMocks.checkSession).not.toHaveBeenCalled()
    })

    // It set the session's cookie but got no further, so nothing else will
    // tell this page
    it("[SYNC-G-106] checks whose session it is when the sign-in doesn't finish", async () => {
      localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'u2')
      const startedAt = Date.now()

      while (Date.now() - startedAt < 90_000) {
        authenticate()
        await vi.advanceTimersByTimeAsync(30_000)
      }

      expect(authMocks.checkSession).toHaveBeenCalled()
    })
  })

  it('stays on the page when the session is of the user it shows', async () => {
    authMocks.currentUserId = 'u1'
    onTestFinished(() => {
      authMocks.currentUserId = null
    })
    await store.connect()

    authenticate()

    expect(store.state).toBe('authenticated')
    expect(restartMocks.restartPage).not.toHaveBeenCalled()
  })

  it('pulls its own scope and the current workspace once authenticated', async () => {
    await store.connect()
    authenticate()

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'user:u1', cursor: null, firstLoad: true },
      { type: 'pull', scope: 'workspace:ws-1', cursor: null, firstLoad: true },
    ])
  })

  it('[SYNC-G-304] drops a queued create a reset includes and lacks, and keeps one it does not include', async () => {
    const { useObjectPoolStore } = await import('./objectPool')
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    for (const [id, mutationId] of [
      ['deleted-since', 3],
      ['not-yet-processed', 4],
    ] as const) {
      pool.set(makeEvent({ id, workspaceId: 'ws-1' }), { scope, isTemp: true })
      pool.markTempSent(id, mutationId)
    }
    await store.connect()
    authenticate()

    receive(syncMessage({ confirmedUpTo: 3 }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pool.getAll('event').map((event) => event.id)).toEqual([
      'not-yet-processed',
    ])
  })

  // As when someone else responded for this user, and the server kept theirs
  it('[SYNC-G-304] drops a queued create that a later message includes under another id', async () => {
    const { offPoolChange, onPoolChange, useObjectPoolStore } =
      await import('./objectPool')
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    await store.connect()
    authenticate()
    receive(syncMessage({ to: 'c1' }))
    for (const [id, mutationId] of [
      ['stored-as-another', 3],
      ['stored', 4],
      ['not-yet-processed', 5],
    ] as const) {
      pool.set(makeEvent({ id, workspaceId: 'ws-1' }), { scope, isTemp: true })
      pool.markTempSent(id, mutationId)
    }
    const removed: string[] = []
    const noteRemoval = (change: PoolChange) => {
      if (change.type === 'remove') removed.push(change.id)
    }
    onPoolChange(noteRemoval)

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        confirmedMutations: [3, 4],
        objects: ['another', 'stored'].map((id) =>
          makeEvent({ id, workspaceId: 'ws-1' })
        ),
      })
    )
    offPoolChange(noteRemoval)

    expect(
      pool
        .getAll('event')
        .map((event) => event.id)
        .sort()
    ).toEqual(['another', 'not-yet-processed', 'stored'])
    // From the cache too
    expect(removed).toEqual(['stored-as-another'])
  })

  it('[SYNC-G-304] waits for the whole of a split first load before taking a queued create for deleted', async () => {
    const { useObjectPoolStore } = await import('./objectPool')
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    for (const id of ['in-second-part', 'deleted-since']) {
      pool.set(makeEvent({ id, workspaceId: 'ws-1' }), { scope, isTemp: true })
      pool.markTempSent(id, 3)
    }
    await store.connect()
    authenticate()

    receive(
      syncMessage({
        to: null,
        complete: false,
        completeTypes: ['workspace', 'member'],
        confirmedUpTo: 3,
      })
    )
    const afterFirstPart = pool
      .getAll('event')
      .map((event) => event.id)
      .sort()
    receive(
      syncMessage({
        from: null,
        reset: false,
        confirmedUpTo: 3,
        objects: [makeEvent({ id: 'in-second-part', workspaceId: 'ws-1' })],
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect([
      afterFirstPart,
      pool.getAll('event').map((event) => event.id),
    ]).toEqual([['deleted-since', 'in-second-part'], ['in-second-part']])
  })

  describe('[SYNC-G-1009] catching up as of now', () => {
    async function synced(): Promise<void> {
      await store.connect()
      authenticate()
      receive(syncMessage({ to: 'c1' }))
    }

    function tick(): Promise<void> {
      return new Promise((resolve) => setTimeout(resolve, 0))
    }

    function settled(promise: Promise<void>): () => boolean {
      let done = false
      void promise.then(() => (done = true))
      return () => done
    }

    it('waits for the answer to its own pull, not for any message', async () => {
      await synced()
      const done = settled(store.catchUp('workspace:ws-1'))
      const asked = sent('pull').at(-1)!
      expect(asked).toMatchObject({ scope: 'workspace:ws-1', cursor: 'c1' })
      expect(asked.requestId).toEqual(expect.any(String))
      // Catching up isn't a check: the server needn't read the whole scope
      expect(asked).not.toHaveProperty('verify')

      receive(syncMessage({ from: 'c1', to: 'c2', reset: false }))
      await tick()
      expect(done()).toBe(false)

      receive(
        syncMessage({
          from: 'c2',
          to: 'c3',
          reset: false,
          requestId: asked.requestId,
        })
      )
      await tick()
      expect(done()).toBe(true)
    })

    it('goes on waiting when its answer was dropped, asking again under the same name', async () => {
      await synced()
      const done = settled(store.catchUp('workspace:ws-1'))
      const { requestId } = sent('pull').at(-1)!

      receive(syncMessage({ from: 'other', to: 'c9', reset: false, requestId }))
      await tick()
      expect(done()).toBe(false)
      expect(sent('pull').at(-1)).toMatchObject({ cursor: 'c1', requestId })

      receive(syncMessage({ from: 'c1', to: 'c9', reset: false, requestId }))
      await tick()
      expect(done()).toBe(true)
    })

    it('takes in an answer named for a pull it no longer waits for', async () => {
      await synced()
      const { onSyncApplied } = await import('@/api/syncEvents')
      const seen: unknown[] = []
      onSyncApplied((event) => seen.push(event))

      receive(
        syncMessage({
          from: 'c1',
          to: 'c2',
          reset: false,
          requestId: 'asked-before-a-reload',
          objects: [makeEvent({ id: 'evt-9' })],
        })
      )

      expect(useObjectPoolStore().get('event', 'evt-9')).toBeDefined()
      expect(seen).toHaveLength(1)
    })

    it('waits for nothing without a connection', async () => {
      await expect(store.catchUp('workspace:ws-1')).resolves.toBeUndefined()
    })
  })

  it('pulls from the cursor restored from the cache', async () => {
    store.restoreScope({
      scope: Scope.workspace('ws-1'),
      cursor: 'cached-cursor',
    })
    await store.connect()
    authenticate()

    expect(sent('pull')).toContainEqual({
      type: 'pull',
      scope: 'workspace:ws-1',
      cursor: 'cached-cursor',
    })
  })

  it('[SYNC-G-313] leaves the periodic full sync to the server, whatever the phone clock says', async () => {
    vi.useFakeTimers({ now: Date.now() - 2 * 24 * 60 * 60 * 1000 })
    store.restoreScope({
      scope: Scope.workspace('ws-1'),
      cursor: 'cached-cursor',
    })
    await store.connect()

    expect(lastSocket.url).not.toContain('since=')
    authenticate()
    expect(sent('pull')).toContainEqual(
      expect.objectContaining({ cursor: 'cached-cursor' })
    )
  })

  it('replaces the scope on a reset and keeps the new cursor', async () => {
    await store.connect()
    authenticate()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'evt-stale' })], {
      scope: Scope.workspace('ws-1'),
    })

    receive(syncMessage({ objects: [makeEvent({ id: 'evt-fresh' })] }))

    expect(pool.get('event', 'evt-stale')).toBeUndefined()
    expect(pool.get('event', 'evt-fresh')).toBeDefined()
    expect(store.getCursor('workspace:ws-1')).toBe('c1')
    expect(store.getSyncedAt('ws-1')).toBe('2026-07-12T10:00:00.000Z')
    expect(store.hasSynced).toBe(true)
  })

  it('merges a message that follows on from its cursor', async () => {
    await store.connect()
    authenticate()
    const pool = useObjectPoolStore()
    receive(syncMessage({ objects: [makeEvent({ id: 'evt-1' })] }))

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [makeEvent({ id: 'evt-2' })],
        deleted: [{ objectType: 'event', id: 'evt-1' }],
      })
    )

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('event', 'evt-2')).toBeDefined()
    expect(store.getCursor('workspace:ws-1')).toBe('c2')
  })

  it('[SYNC-G-312] ignores a message that does not follow on, and pulls again from its cursor', async () => {
    await store.connect()
    authenticate()
    const pool = useObjectPoolStore()
    receive(syncMessage({}))
    lastSocket.send.mockClear()

    receive(
      syncMessage({
        from: 'c-other',
        to: 'c3',
        reset: false,
        objects: [makeEvent({ id: 'evt-skipped' })],
      })
    )

    expect(pool.get('event', 'evt-skipped')).toBeUndefined()
    expect(store.getCursor('workspace:ws-1')).toBe('c1')
    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'workspace:ws-1', cursor: 'c1' },
    ])
  })

  it('[SYNC-G-301 property] ends holding exactly what the server holds, through lost, repeated and overtaken messages and resets, once quiet and pulled again', async () => {
    const IDS = ['evt-1', 'evt-2', 'evt-3']
    const actionArb = fc.oneof(
      fc.record({
        kind: fc.constant('put' as const),
        id: fc.constantFrom(...IDS),
      }),
      fc.record({
        kind: fc.constant('delete' as const),
        id: fc.constantFrom(...IDS),
      }),
      fc.record({ kind: fc.constant('compact' as const) }),
      fc.record({
        kind: fc.constant('deliver' as const),
        pick: fc.nat(),
        repeat: fc.boolean(),
      }),
      fc.record({ kind: fc.constant('lose' as const), pick: fc.nat() })
    )
    await fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 25 }), async (actions) => {
        startFreshPinia()
        const { useWebSocketStore } = await import('./websocket')
        const socket = useWebSocketStore()
        await socket.connect()

        // The server: its objects, the id each change touched (change n
        // takes cursor `c${n}` to `c${n + 1}`), and the cursors before
        // `oldest` that compaction forgot
        const held = new Map<string, ReturnType<typeof makeEvent>>()
        const changes: string[] = []
        let oldest = 0
        let lastSent: string | null = null
        let version = 0
        let inFlight: Record<string, unknown>[] = []
        let pullsAnswered = 0

        function catchUpFrom(cursor: string | null) {
          const head = `c${changes.length}`
          const since = Number(cursor?.slice(1))
          if (since >= oldest && since <= changes.length) {
            const touched = [...new Set(changes.slice(since))]
            return syncMessage({
              reset: false,
              from: cursor,
              to: head,
              objects: touched.flatMap((id) => held.get(id) ?? []),
              deleted: touched
                .filter((id) => !held.has(id))
                .map((id) => ({ objectType: 'event', id })),
            })
          } else {
            return syncMessage({
              reset: true,
              from: cursor,
              to: head,
              objects: [...held.values()],
            })
          }
        }

        function send(cursor: string | null): void {
          inFlight.push(catchUpFrom(cursor))
          lastSent = `c${changes.length}`
        }

        function answerPulls(): void {
          const pulls = sent('pull').filter(
            (pull) => pull.scope === 'workspace:ws-1'
          )
          for (const pull of pulls.slice(pullsAnswered)) {
            send(pull.cursor as string | null)
          }
          pullsAnswered = pulls.length
        }

        function settle(): void {
          answerPulls()
          let delivered = 0
          while (inFlight.length > 0) {
            receive(inFlight.shift()!)
            answerPulls()
            delivered++
            expect(delivered).toBeLessThan(500)
          }
        }

        authenticate()
        for (const action of actions) {
          answerPulls()
          if (action.kind === 'put') {
            version++
            held.set(
              action.id,
              makeEvent({
                id: action.id,
                workspaceId: 'ws-1',
                name: `v${version}`,
                updatedAt: new Date(
                  Date.UTC(2026, 0, 1, 0, 0, version)
                ).toISOString(),
              })
            )
            changes.push(action.id)
            send(lastSent)
          } else if (action.kind === 'delete') {
            held.delete(action.id)
            changes.push(action.id)
            send(lastSent)
          } else if (action.kind === 'compact') {
            oldest = changes.length
          } else if (inFlight.length > 0) {
            const index = action.pick % inFlight.length
            const message = inFlight[index]
            if (action.kind === 'lose' || !action.repeat) {
              inFlight = inFlight.filter((_, i) => i !== index)
            }
            if (action.kind === 'deliver') {
              receive(message)
            }
          }
        }
        settle()
        socket.pullScope(Scope.workspace('ws-1'))
        settle()

        const inPool = new Map(
          useObjectPoolStore()
            .getAll('event')
            .map((event) => [event.id, event.name])
        )
        const onServer = new Map(
          [...held.values()].map((event) => [event.id, event.name])
        )
        expect(inPool).toEqual(onServer)
        expect(socket.getCursor(Scope.workspace('ws-1'))).toBe(
          `c${changes.length}`
        )
      }),
      { numRuns: 500 }
    )
  }, 30_000)

  it("[SYNC-G-314 property] takes in others' changes as each message arrives, through lost, repeated and overtaken messages and resets, whatever of its own waits or is refused", async () => {
    const IDS = ['evt-1', 'evt-2', 'evt-3']
    const actionArb = fc.oneof(
      fc.record({
        kind: fc.constant('theirs' as const),
        id: fc.constantFrom(...IDS),
        field: fc.constantFrom('name' as const, 'description' as const),
      }),
      // A change of this client's that the queue holds, stuck or failing
      fc.record({
        kind: fc.constant('mine' as const),
        id: fc.constantFrom(...IDS),
      }),
      // The server refuses one, so it is rolled back
      fc.record({ kind: fc.constant('refused' as const), pick: fc.nat() }),
      // The server forgets old cursors, so catching up from one is a reset
      fc.record({ kind: fc.constant('compact' as const) }),
      fc.record({
        kind: fc.constant('deliver' as const),
        pick: fc.nat(),
        repeat: fc.boolean(),
      }),
      fc.record({ kind: fc.constant('lose' as const), pick: fc.nat() })
    )
    await fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 30 }), async (actions) => {
        startFreshPinia()
        const { useWebSocketStore } = await import('./websocket')
        const socket = useWebSocketStore()
        const pool = useObjectPoolStore()
        await socket.connect()

        let version = 0
        type Event = ReturnType<typeof makeEvent>
        function stamped(id: string, fields: Partial<Event>) {
          version++
          return makeEvent({
            id,
            workspaceId: 'ws-1',
            name: 'Before',
            description: 'Before',
            ...fields,
            updatedAt: new Date(
              Date.UTC(2026, 0, 1, 0, 0, version)
            ).toISOString(),
          })
        }
        const held = new Map(IDS.map((id) => [id, stamped(id, {})]))
        const changes: string[] = []
        let oldest = 0
        let lastSent: string | null = null
        let inFlight: Record<string, unknown>[] = []
        let pullsAnswered = 0
        // This client's waiting changes, oldest first
        const mine: { id: string; pendingId: string; name: string }[] = []

        function catchUpFrom(cursor: string | null) {
          const head = `c${changes.length}`
          const since = Number(cursor?.slice(1))
          if (cursor === null || since < oldest) {
            return syncMessage({
              from: cursor,
              to: head,
              objects: [...held.values()],
            })
          } else {
            const touched = [...new Set(changes.slice(since))]
            return syncMessage({
              reset: false,
              from: cursor,
              to: head,
              objects: touched.map((id) => held.get(id)!),
            })
          }
        }

        function send(cursor: string | null): void {
          inFlight.push(catchUpFrom(cursor))
          lastSent = `c${changes.length}`
        }

        function answerPulls(): void {
          const pulls = sent('pull').filter(
            (pull) => pull.scope === 'workspace:ws-1'
          )
          for (const pull of pulls.slice(pullsAnswered)) {
            send(pull.cursor as string | null)
          }
          pullsAnswered = pulls.length
        }

        // Others' values for every field, and this client's own on top
        // where it has one waiting
        function expectShown(object: Event): void {
          const waiting = mine.filter((change) => change.id === object.id)
          let name = object.name
          if (waiting.length > 0) {
            name = waiting[waiting.length - 1]!.name
          }
          const shown = pool.get('event', object.id)
          expect({
            id: object.id,
            name: shown?.name,
            description: shown?.description,
          }).toEqual({
            id: object.id,
            name,
            description: object.description,
          })
        }

        // A message the client takes in shows every change it carries
        // at once
        function deliver(message: Record<string, unknown>): void {
          receive(message)
          if (socket.getCursor(Scope.workspace('ws-1')) === message.to) {
            for (const object of message.objects as Event[]) {
              expectShown(object)
            }
          }
        }

        authenticate()
        for (const action of actions) {
          answerPulls()
          if (action.kind === 'theirs') {
            held.set(
              action.id,
              stamped(action.id, {
                ...held.get(action.id)!,
                [action.field]: `theirs-${version + 1}`,
              })
            )
            changes.push(action.id)
            send(lastSent)
          } else if (action.kind === 'mine') {
            const name = `mine-${mine.length + 1}`
            const pendingId = pool.addPending('event', action.id, { name })
            mine.push({ id: action.id, pendingId, name })
          } else if (action.kind === 'refused') {
            if (mine.length > 0) {
              const [change] = mine.splice(action.pick % mine.length, 1)
              pool.removePending(change!.pendingId)
            }
          } else if (action.kind === 'compact') {
            oldest = changes.length
          } else if (inFlight.length > 0) {
            const index = action.pick % inFlight.length
            const message = inFlight[index]!
            if (action.kind === 'lose' || !action.repeat) {
              inFlight = inFlight.filter((_, i) => i !== index)
            }
            if (action.kind === 'deliver') {
              deliver(message)
            }
          }
        }
        answerPulls()
        socket.pullScope(Scope.workspace('ws-1'))
        let delivered = 0
        answerPulls()
        while (inFlight.length > 0) {
          deliver(inFlight.shift()!)
          answerPulls()
          delivered++
          expect(delivered).toBeLessThan(500)
        }

        for (const object of held.values()) {
          expectShown(object)
        }
      }),
      { numRuns: 300 }
    )
  }, 30_000)

  it('[SYNC-G-317 property] applies whatever it can of any run of messages, keeps its own pending change, records the rest until a clean reset, and keeps its cursor moving', async () => {
    const IDS = ['evt-1', 'evt-2', 'evt-bad']
    const messageArb = fc.record({
      reset: fc.boolean(),
      objects: fc.array(
        fc.oneof(
          fc.record({
            kind: fc.constant('event'),
            id: fc.constantFrom(...IDS),
          }),
          fc.record({ kind: fc.constant('unknown'), id: fc.constant('h-1') })
        ),
        { maxLength: 4 }
      ),
      deleted: fc.subarray(IDS),
    })
    await fc.assert(
      fc.property(
        fc.array(messageArb, { minLength: 1, maxLength: 8 }),
        async (messages) => {
          startFreshPinia()
          const { useWebSocketStore } = await import('./websocket')
          const socket = useWebSocketStore()
          await socket.connect()
          authenticate()
          vi.spyOn(console, 'warn').mockImplementation(() => {})
          const pool = useObjectPoolStore()
          // A change of this client's own, still waiting for the server
          pool.addPending('event', 'evt-2', { name: 'mine' })
          const apply = pool.applyUpdate.bind(pool)
          vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
            if (update.objects?.some((o) => o.id === 'evt-bad')) {
              throw new Error('apply failed')
            }
            apply(scope, update)
          })
          const held = new Map<string, string>()
          let problems = new Set<string>()
          let cursor: string | null = null
          let version = 0
          let mine = true
          for (const [index, message] of messages.entries()) {
            const reset = message.reset || cursor === null
            const objects = message.objects.map((object) => {
              version++
              const updatedAt = new Date(
                Date.UTC(2026, 0, 1, 0, 0, version)
              ).toISOString()
              if (object.kind === 'unknown') {
                return { id: object.id, objectType: 'hologram', updatedAt }
              } else {
                return makeEvent({
                  id: object.id,
                  name: `v${version}`,
                  updatedAt,
                })
              }
            })
            // A range sends each object's latest state: changed or deleted
            let deleted: { objectType: string; id: string }[] = []
            let from: string | null = null
            if (!reset) {
              deleted = message.deleted
                .filter((id) => !objects.some((object) => object.id === id))
                .map((id) => ({ objectType: 'event', id }))
              from = cursor
            }
            const to = `c${index + 1}`
            receive(syncMessage({ reset, from, to, objects, deleted }))

            const hadMine = held.has('evt-2')
            if (reset) {
              held.clear()
              problems = new Set()
            }
            for (const { id } of deleted) held.delete(id)
            for (const object of objects) {
              if (object.objectType === 'hologram' || object.id === 'evt-bad') {
                problems.add(object.id)
              } else {
                held.set(object.id, (object as { name: string }).name)
              }
            }
            cursor = to
            // Its object gone from the server, the pending change goes too
            if (hadMine && !held.has('evt-2')) {
              mine = false
            }

            const inPool = new Map(
              pool.getAll('event').map((event) => [event.id, event.name])
            )
            const shown = new Map(held)
            if (mine && shown.has('evt-2')) {
              shown.set('evt-2', 'mine')
            }
            expect(inPool).toEqual(shown)
            expect(
              new Set(socket.syncProblems.map((p: { id: string }) => p.id))
            ).toEqual(problems)
            expect(socket.possiblyStale).toBe(problems.size > 0)
            expect(socket.getCursor(Scope.workspace('ws-1'))).toBe(to)
          }
          vi.restoreAllMocks()
        }
      ),
      { numRuns: 100 }
    )
  }, 30_000)

  it('[SYNC-G-317] applies the rest of a message when one change cannot be applied', async () => {
    await store.connect()
    authenticate()
    receive(syncMessage({}))
    const pool = useObjectPoolStore()
    const apply = pool.applyUpdate.bind(pool)
    vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
      if (
        update.kind === 'merge' &&
        update.objects?.some((o) => o.id === 'evt-bad')
      ) {
        throw new Error('apply failed')
      }
      apply(scope, update)
    })

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [makeEvent({ id: 'evt-bad' }), makeEvent({ id: 'evt-good' })],
      })
    )

    expect(pool.get('event', 'evt-good')).toBeDefined()
    expect(store.getCursor('workspace:ws-1')).toBe('c2')
    expect(store.possiblyStale).toBe(true)
    expect(store.syncProblems).toEqual([
      expect.objectContaining({
        scope: 'workspace:ws-1',
        objectType: 'event',
        id: 'evt-bad',
      }),
    ])
  })

  it('[SYNC-G-317] records a change of a type it does not know, and goes on', async () => {
    await store.connect()
    authenticate()
    receive(syncMessage({}))

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          {
            id: 'x-1',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
    )

    expect(store.getCursor('workspace:ws-1')).toBe('c2')
    expect(store.syncProblems).toEqual([
      expect.objectContaining({ objectType: 'hologram', id: 'x-1' }),
    ])
  })

  it('is no longer possibly out of date once a reset of that scope applies', async () => {
    await store.connect()
    authenticate()
    receive(syncMessage({}))
    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          {
            id: 'x-1',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
    )

    receive(syncMessage({ to: 'c3' }))

    expect(store.possiblyStale).toBe(false)
  })

  it('[SYNC-G-806] counts each overwrite report it receives once', async () => {
    await store.connect()
    authenticate()
    const overwritten = makeNotification({
      id: 'n-over',
      kind: 'change_overwritten',
    })
    const later = makeNotification({
      id: 'n-later',
      kind: 'change_overwritten',
    })
    const other = makeNotification({ id: 'n-other' })
    // Only a notification reports an overwrite, whatever else has a kind
    const notANotification = { ...makeEvent(), kind: 'change_overwritten' }

    receive(
      syncMessage({
        scope: 'user:u1',
        objects: [overwritten, other, notANotification],
      })
    )
    receive(
      syncMessage({ scope: 'user:u1', to: 'c2', objects: [overwritten, later] })
    )

    expect(store.overwrites).toBe(2)
  })

  it('puts its own scope in the personal part of the pool', async () => {
    await store.connect()
    authenticate()
    const pool = useObjectPoolStore()

    receive(
      syncMessage({
        scope: 'user:u1',
        objects: [makeEvent({ id: 'personal-1' })],
      })
    )

    expect(pool.scopesOf('personal-1')).toEqual([Scope.personal()])
    expect(store.hasSynced).toBe(false)
  })

  it('pulls a workspace when switching to it', async () => {
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()

    store.openWorkspace('ws-2')

    await vi.waitFor(() =>
      expect(sent('pull')).toEqual([
        {
          type: 'pull',
          scope: 'workspace:ws-2',
          cursor: null,
          firstLoad: true,
        },
      ])
    )
  })

  it('goes on following the workspace the user came from', async () => {
    await store.connect()
    authenticate()

    store.openWorkspace('ws-2')

    expect(sent('unfollow')).toEqual([])
    expect(store.follows('workspace:ws-1')).toBe(true)
    expect(store.follows('workspace:ws-2')).toBe(true)
  })

  // Followed, every change there would still cost the server a pull
  it('stops following a workspace it leaves', async () => {
    await store.connect()
    authenticate()

    store.leaveWorkspace('ws-1')

    expect(sent('unfollow')).toEqual([
      { type: 'unfollow', scope: 'workspace:ws-1' },
    ])
  })

  it('[SYNC-G-312] pulls again after a quiet minute, in case a poke was lost', async () => {
    vi.useFakeTimers()
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()

    // Answer each ping, or the watchdog reconnects
    async function quietSeconds(seconds: number) {
      for (let i = 0; i < seconds / 10; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        receive({ type: 'pong' })
      }
    }

    await quietSeconds(30)
    expect(sent('pull')).toEqual([])

    await quietSeconds(40)
    expect(sent('pull').map((m) => m.scope)).toEqual([
      'user:u1',
      'workspace:ws-1',
    ])
  })

  it('[SYNC-G-403] names its client in pulls, so messages can say what they confirm', async () => {
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()

    store.setClientId('client-1')

    expect(sent('pull')).toContainEqual({
      type: 'pull',
      scope: 'workspace:ws-1',
      cursor: null,
      clientId: 'client-1',
      firstLoad: true,
    })
  })

  it('[SYNC-G-1104] tells which client it is, for diagnostics', () => {
    expect(store.getClientId()).toBeNull()

    store.setClientId('client-1')

    expect(store.getClientId()).toBe('client-1')
  })

  it('[SYNC-G-403] reports what each applied message confirmed', async () => {
    const { onSyncApplied } = await import('@/api/syncEvents')
    const seen: unknown[] = []
    const stop = onSyncApplied((event) => seen.push(event))
    await store.connect()
    authenticate()
    store.restoreScope({ scope: Scope.workspace('ws-1'), cursor: 'c0' })

    receive(syncMessage({ reset: false, from: 'c0', confirmedMutations: [4] }))
    stop()

    expect(seen).toEqual([
      { scope: 'workspace:ws-1', confirmedMutations: [4], reset: false },
    ])
  })

  // So a create's answer that comes after it can't bring back what the
  // load lacked (SYNC-G-303)
  it('[SYNC-G-303] reports how far a whole load includes this client', async () => {
    const { onSyncApplied } = await import('@/api/syncEvents')
    const seen: { confirmedUpTo?: number }[] = []
    const stop = onSyncApplied((event) => seen.push(event))
    await store.connect()
    authenticate()

    receive(syncMessage({ confirmedUpTo: 3 }))
    stop()

    expect(seen.map((event) => event.confirmedUpTo)).toEqual([3])
  })

  // The server names the user, not the device, behind a change: a change
  // from the user's other device reads as any other member's would
  it("[SYNC-G-902] applies a change from the user's other device as anyone's, confirming nothing of this one's", async () => {
    const { onSyncApplied } = await import('@/api/syncEvents')
    const seen: unknown[] = []
    const stop = onSyncApplied((event) => seen.push(event))
    await store.connect()
    authenticate()
    receive(syncMessage({ objects: [makeTaskList()] }))

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          makeTaskList({
            name: 'Camping',
            updatedAt: '2026-01-02T00:00:00.000Z',
          }),
        ],
        changedBy: { 'list-1': 'u1' },
        confirmedMutations: [],
      })
    )
    stop()

    expect(useObjectPoolStore().get('taskList', 'list-1')?.name).toBe('Camping')
    expect(store.changedBy['list-1']).toMatchObject({ userId: 'u1' })
    expect(seen.at(-1)).toEqual({
      scope: 'workspace:ws-1',
      confirmedMutations: [],
      reset: false,
    })
  })

  it('[SYNC-G-1004] remembers who changed each object', async () => {
    await store.connect()
    authenticate()

    receive(syncMessage({ changedBy: { 'evt-1': 'u2' } }))

    expect(store.changedBy['evt-1']).toMatchObject({ userId: 'u2' })
  })

  it('[SYNC-G-804] rebuilds every followed scope from the server on request', async () => {
    store.restoreScope({
      scope: Scope.workspace('ws-1'),
      cursor: 'cached-cursor',
    })
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()

    store.rebuildFromServer()

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'user:u1', cursor: null, firstLoad: true },
      { type: 'pull', scope: 'workspace:ws-1', cursor: null, firstLoad: true },
    ])
  })

  // A rebuild arrives as a first load, in parts; until the last, what the
  // pool holds is part of the data set
  it('[SYNC-G-801] [SYNC-G-804] counts a rebuilt scope caught up only once all of it has arrived', async () => {
    await store.connect()
    authenticate()
    receive(syncMessage({ to: 'c1' }))
    expect(store.caughtUpScopes).toContain('workspace:ws-1')

    store.rebuildFromServer()
    expect(store.caughtUpScopes).not.toContain('workspace:ws-1')
    receive(syncMessage({ to: null, complete: false }))
    expect(store.caughtUpScopes).not.toContain('workspace:ws-1')

    receive(syncMessage({ reset: false, to: 'c2' }))
    expect(store.caughtUpScopes).toContain('workspace:ws-1')
  })

  describe('one message', () => {
    async function followed() {
      await store.connect()
      authenticate()
      receive(syncMessage({}))
    }

    async function confirmations() {
      const { onSyncApplied } = await import('@/api/syncEvents')
      const seen: unknown[] = []
      onSyncApplied((event) => seen.push(event))
      return seen
    }

    it('keeps its cursor for a message that carries none', async () => {
      await followed()

      receive(syncMessage({ from: 'c1', to: null, reset: false }))

      expect(store.getCursor('workspace:ws-1')).toBe('c1')
    })

    it('[SYNC-G-206] counts a scope loaded only once its first load has all arrived', async () => {
      await store.connect()
      authenticate()

      receive(syncMessage({ to: null, complete: false }))
      receive(syncMessage({ scope: 'user:u1', to: null, complete: false }))
      expect(store.isComplete('workspace:ws-1')).toBe(false)
      expect(store.isComplete('workspace:ws-1', 'event')).toBe(false)

      receive(syncMessage({ reset: false, to: 'c1' }))
      expect(store.isComplete('workspace:ws-1')).toBe(true)
      expect(store.isComplete(Scope.personal())).toBe(false)
    })

    it('[SYNC-G-206] [SYNC-G-1007] knows which collections a first load already brought', async () => {
      await store.connect()
      authenticate()

      receive(
        syncMessage({ to: null, complete: false, completeTypes: ['event'] })
      )

      expect(store.isComplete('workspace:ws-1', 'event')).toBe(true)
      expect(store.isComplete('workspace:ws-1', 'vote')).toBe(false)
    })

    it('[SYNC-G-205] counts the event a first part completes as arrived whole, and only that one', async () => {
      await store.connect()
      authenticate()

      receive(
        syncMessage({
          to: null,
          complete: false,
          completeTypes: ['event'],
          completeEventId: 'evt-1',
        })
      )

      expect(store.isEventComplete('workspace:ws-1', 'evt-1')).toBe(true)
      expect(store.isEventComplete('workspace:ws-1', 'evt-2')).toBe(false)
      expect(store.isComplete('workspace:ws-1', 'vote')).toBe(false)
    })

    it('[SYNC-G-205] counts an event as arrived whole once its whole scope has, and not before', async () => {
      await store.connect()
      authenticate()
      expect(store.isEventComplete('workspace:ws-1', 'evt-1')).toBe(false)

      receive(syncMessage({}))

      expect(store.isEventComplete('workspace:ws-1', 'evt-1')).toBe(true)
    })

    it('remembers when a workspace last synced', async () => {
      await followed()

      receive(
        syncMessage({
          from: 'c1',
          to: 'c2',
          reset: false,
          syncedAt: '2026-07-12T11:00:00.000Z',
        })
      )

      expect(store.getSyncedAt('ws-1')).toBe('2026-07-12T11:00:00.000Z')
    })

    it('does not say a workspace synced when only its own scope did', async () => {
      await store.connect()
      authenticate()

      receive(syncMessage({ scope: 'user:u1' }))

      expect(store.hasSynced).toBe(false)
    })

    it('[SYNC-G-317] records a change of an unknown type once, as unknown', async () => {
      await followed()

      receive(
        syncMessage({
          from: 'c1',
          to: 'c2',
          reset: false,
          objects: [
            {
              id: 'x-1',
              objectType: 'hologram',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
        })
      )

      expect(store.syncProblems).toEqual([
        {
          scope: 'workspace:ws-1',
          objectType: 'hologram',
          id: 'x-1',
          error: 'unknown object type',
        },
      ])
    })

    it('[SYNC-G-317] still empties a reset scope when the reset cannot apply whole', async () => {
      await followed()
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-old' })], {
        scope: Scope.workspace('ws-1'),
      })
      const apply = pool.applyUpdate.bind(pool)
      let failed = false
      vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
        if (update.kind === 'replace' && update.objects.length > 0 && !failed) {
          failed = true
          throw new Error('apply failed')
        }
        apply(scope, update)
      })

      receive(
        syncMessage({ to: 'c2', objects: [makeEvent({ id: 'evt-new' })] })
      )
      await vi.waitFor(() =>
        expect(pool.get('event', 'evt-old')).toBeUndefined()
      )

      expect(pool.get('event', 'evt-new')).toBeDefined()
    })

    it('[SYNC-G-317] still deletes what a message deletes when its changes cannot apply whole', async () => {
      await followed()
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ id: 'evt-gone' })], {
        scope: Scope.workspace('ws-1'),
      })
      const apply = pool.applyUpdate.bind(pool)
      vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
        if (update.kind === 'merge' && update.objects?.length) {
          throw new Error('apply failed')
        }
        apply(scope, update)
      })

      receive(
        syncMessage({
          from: 'c1',
          to: 'c2',
          reset: false,
          objects: [makeEvent({ id: 'evt-bad' })],
          deleted: [{ objectType: 'event', id: 'evt-gone' }],
        })
      )

      expect(pool.get('event', 'evt-gone')).toBeUndefined()
    })

    it('[SYNC-G-1004] keeps who changed what across messages', async () => {
      await followed()

      receive(
        syncMessage({
          from: 'c1',
          to: 'c2',
          reset: false,
          changedBy: { 'evt-1': 'u2' },
        })
      )
      receive(
        syncMessage({
          from: 'c2',
          to: 'c3',
          reset: false,
          changedBy: { 'evt-2': 'u3' },
        })
      )

      expect(store.changedBy['evt-1']).toMatchObject({ userId: 'u2' })
      expect(store.changedBy['evt-2']).toMatchObject({ userId: 'u3' })
    })

    it('[SYNC-G-403] confirms nothing until a first load has all arrived, and says so plainly', async () => {
      await store.connect()
      authenticate()
      const seen = await confirmations()

      receive(syncMessage({ to: null, complete: false }))
      expect(seen).toEqual([])

      receive(syncMessage({ reset: false, to: 'c1' }))
      expect(seen).toEqual([
        { scope: 'workspace:ws-1', confirmedMutations: [], reset: false },
      ])
    })
  })

  describe('losing access', () => {
    async function inWorkspaceBeta() {
      await store.connect()
      authenticate()
      const pool = useObjectPoolStore()
      receive(
        syncMessage({
          scope: 'user:u1',
          to: 'u1-c1',
          objects: [makeWorkspace({ id: 'ws-2', name: 'Beta' })],
        })
      )
      pool.importObjects([makeEvent({ id: 'evt-beta' })], {
        scope: Scope.workspace('ws-2'),
      })
      return pool
    }

    // The user is looking at Beta; the default mock is back after the test
    async function viewingBeta() {
      const { useWorkspaceStore } = await import('./workspace')
      const original = vi.mocked(useWorkspaceStore).getMockImplementation()!
      onTestFinished(() => {
        vi.mocked(useWorkspaceStore).mockImplementation(original)
      })
      const switchWorkspace = vi.fn()
      vi.mocked(useWorkspaceStore).mockReturnValue({
        currentWorkspaceId: 'ws-2',
        initialize: vi.fn(),
        markLost: losses.markLost,
        markDropped: losses.markDropped,
        markRegained: losses.markRegained,
        isYours: losses.isYours,
        switchWorkspace,
      } as unknown as ReturnType<typeof useWorkspaceStore>)
      return switchWorkspace
    }

    async function toasts() {
      const { useNotificationsStore } = await import('./notifications')
      return useNotificationsStore().notifications.map((n) => n.message)
    }

    it('[SYNC-G-701] removes a workspace the user lost access to, and says so', async () => {
      const pool = await inWorkspaceBeta()

      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          deleted: [{ objectType: 'workspace', id: 'ws-2' }],
        })
      )

      expect(pool.get('event', 'evt-beta')).toBeUndefined()
      expect(await toasts()).toContain('You no longer have access to Beta.')
    })

    it('[SYNC-G-701] forgets what it knew of the sync of a lost workspace', async () => {
      await inWorkspaceBeta()
      receive(
        syncMessage({
          objects: [
            {
              id: 'x-1',
              objectType: 'hologram',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
        })
      )
      expect(store.isComplete('workspace:ws-1', 'event')).toBe(true)
      expect(store.possiblyStale).toBe(true)

      receive({ type: 'sync_error', scope: 'workspace:ws-1', message: 'nope' })

      expect(store.isComplete('workspace:ws-1', 'event')).toBe(false)
      expect(store.getCursor('workspace:ws-1')).toBeUndefined()
      expect(store.possiblyStale).toBe(false)
    })

    it('[SYNC-G-701] takes a lost workspace out of storage, not only out of memory', async () => {
      await inWorkspaceBeta()
      const { onPoolChange, offPoolChange } = await import('./objectPool')
      const changes: string[] = []
      const listener = (change: { type: string; scope?: string }) => {
        changes.push(`${change.type} ${change.scope ?? ''}`)
      }
      onPoolChange(listener)
      onTestFinished(() => offPoolChange(listener))

      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          deleted: [{ objectType: 'workspace', id: 'ws-2' }],
        })
      )

      expect(changes).toContain(`forgetScope ${Scope.workspace('ws-2')}`)
    })

    it("[SYNC-G-701] says when it was the user's own change", async () => {
      await inWorkspaceBeta()

      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          deleted: [{ objectType: 'workspace', id: 'ws-2' }],
          changedBy: { 'ws-2': 'u1' },
        })
      )

      expect(await toasts()).toContain('You left Beta.')
    })

    // Leaving the workspace in view also gets its next pull refused
    it('says once that the user left a workspace', async () => {
      await inWorkspaceBeta()
      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          deleted: [{ objectType: 'workspace', id: 'ws-2' }],
          changedBy: { 'ws-2': 'u1' },
        })
      )

      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(await toasts()).toEqual(['You left Beta.'])
    })

    it('[SYNC-G-701] treats a refused workspace pull as lost access', async () => {
      const pool = await inWorkspaceBeta()

      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(pool.get('event', 'evt-beta')).toBeUndefined()
      expect(await toasts()).toEqual(['You no longer have access to Beta.'])
    })

    it('tells the workspace store a refused workspace is no longer yours', async () => {
      await inWorkspaceBeta()
      await viewingBeta()

      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect([...losses.ids]).toEqual(['ws-2'])
    })

    it('moves on to a workspace that was not refused too', async () => {
      const pool = await inWorkspaceBeta()
      pool.importObjects(
        ['ws-1', 'ws-3'].map((id) => makeWorkspace({ id })),
        { scope: Scope.personal() }
      )
      losses.ids.add('ws-1')
      const switchWorkspace = await viewingBeta()

      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(switchWorkspace).toHaveBeenCalledExactlyOnceWith('ws-3')
    })

    it("counts a workspace as the user's again when their own data brings it back", async () => {
      await inWorkspaceBeta()
      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          objects: [makeWorkspace({ id: 'ws-2', name: 'Beta' })],
        })
      )

      expect([...losses.ids]).toEqual([])
    })

    it('[SYNC-G-701] names a workspace it knows nothing about as just that', async () => {
      await inWorkspaceBeta()

      receive({ type: 'sync_error', scope: 'workspace:ws-9', message: 'nope' })
      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          deleted: [{ objectType: 'workspace', id: 'ws-8' }],
        })
      )

      expect(await toasts()).toEqual([
        'You no longer have access to a workspace.',
        'You no longer have access to a workspace.',
      ])
    })

    it('loses nothing over a refusal that names no workspace', async () => {
      const pool = await inWorkspaceBeta()

      receive({ type: 'sync_error', scope: 'user:u1', message: 'nope' })
      receive({ type: 'sync_error', message: 'nope' })

      expect(pool.get('event', 'evt-beta')).toBeDefined()
      expect(await toasts()).toEqual([])
    })

    it('[SYNC-G-701] loses access only when a workspace itself leaves the user scope', async () => {
      const pool = await inWorkspaceBeta()
      pool.importObjects([makeEvent({ id: 'evt-1', workspaceId: 'ws-1' })], {
        scope: Scope.workspace('ws-1'),
      })
      receive(syncMessage({ to: 'c1' }))

      receive(
        syncMessage({
          scope: 'user:u1',
          from: 'u1-c1',
          to: 'u1-c2',
          reset: false,
          deleted: [{ objectType: 'member', id: 'mem-9' }],
        })
      )
      receive(
        syncMessage({
          from: 'c1',
          to: 'c2',
          reset: false,
          deleted: [{ objectType: 'workspace', id: 'ws-2' }],
        })
      )

      expect(await toasts()).toEqual([])
    })

    it("[SYNC-G-701] forgets the lost workspace's cursor and sync time", async () => {
      await inWorkspaceBeta()
      receive(syncMessage({ scope: 'workspace:ws-2', to: 'b1' }))

      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(store.getCursor('workspace:ws-2')).toBeUndefined()
      expect(store.getSyncedAt('ws-2')).toBeUndefined()
    })

    it('[SYNC-G-701] says so again when a workspace it got back is lost again', async () => {
      await inWorkspaceBeta()
      await viewingBeta()
      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      receive(syncMessage({ scope: 'workspace:ws-2', to: 'b1' }))
      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(await toasts()).toEqual([
        'You no longer have access to Beta.',
        'You no longer have access to Beta.',
      ])
    })

    it('[SYNC-G-701] moves to another workspace when it loses the one in view', async () => {
      const switchWorkspace = await viewingBeta()
      const pool = await inWorkspaceBeta()
      pool.importObjects([makeWorkspace({ id: 'ws-3', name: 'Gamma' })], {
        scope: Scope.personal(),
      })

      receive({ type: 'sync_error', scope: 'workspace:ws-9', message: 'nope' })
      expect(switchWorkspace).not.toHaveBeenCalled()
      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(switchWorkspace).toHaveBeenCalledWith('ws-3')
    })

    it('stays put when it loses the only workspace in view', async () => {
      const switchWorkspace = await viewingBeta()
      await inWorkspaceBeta()

      receive({ type: 'sync_error', scope: 'workspace:ws-2', message: 'nope' })

      expect(switchWorkspace).not.toHaveBeenCalled()
      expect(reporter.reportSyncEvent).not.toHaveBeenCalledWith(
        'unhandled',
        expect.anything()
      )
    })
  })

  describe('initial sync', () => {
    it('[SYNC-G-204] asks for a first load when it holds nothing for a scope', async () => {
      await store.connect()
      authenticate()

      expect(sent('pull')).toContainEqual(
        expect.objectContaining({ scope: 'workspace:ws-1', firstLoad: true })
      )
    })

    it('[SYNC-G-204] names the event a deep link points at in a first load', async () => {
      const id = '0b5c3a7e-1111-4222-8333-444455556666'
      window.history.pushState({}, '', `/events/${id}/expenses`)
      await store.connect()
      authenticate()
      window.history.pushState({}, '', '/')

      expect(sent('pull')).toContainEqual(
        expect.objectContaining({ scope: 'workspace:ws-1', focusEventId: id })
      )
    })

    it.each([
      ['an event page', (id: string) => `/events/${id}`, true],
      ['a page under another path', (id: string) => `/x/events/${id}`, false],
      ['a longer id', (id: string) => `/events/${id}0`, false],
    ])(
      '[SYNC-G-204] follows a deep link to %s only as far as it is one',
      async (_, path, focused) => {
        const id = '0b5c3a7e-1111-4222-8333-444455556666'
        window.history.pushState({}, '', path(id))
        await store.connect()
        authenticate()
        window.history.pushState({}, '', '/')

        const pulls = sent('pull')
        expect(pulls.some((p) => p.focusEventId === id)).toBe(focused)
        expect(pulls.find((p) => p.scope === 'user:u1')).not.toHaveProperty(
          'focusEventId'
        )
      }
    )

    it('[SYNC-G-204] asks for no first load of its own scope when it holds personal data', async () => {
      useObjectPoolStore().importObjects([makeWorkspace({ id: 'ws-1' })], {
        scope: Scope.personal(),
      })
      await store.connect()
      authenticate()

      expect(
        sent('pull').find((p) => p.scope === 'user:u1')
      ).not.toHaveProperty('firstLoad')
    })

    it('[SYNC-G-205] counts nothing as complete before anything arrived', async () => {
      await store.connect()
      authenticate()

      expect(store.isComplete('workspace:ws-1', 'event')).toBe(false)
    })

    it('[SYNC-G-206] knows which collections of a scope have arrived', async () => {
      await store.connect()
      authenticate()

      receive(
        syncMessage({
          to: null,
          complete: false,
          completeTypes: ['workspace', 'member', 'event'],
          objects: [makeEvent({ id: 'evt-1' })],
        })
      )
      expect(store.isComplete('workspace:ws-1', 'event')).toBe(true)
      expect(store.isComplete('workspace:ws-1', 'expense')).toBe(false)
      expect(store.hasSynced).toBe(true)
      expect(store.getCursor('workspace:ws-1')).toBeUndefined()

      receive(
        syncMessage({ reset: false, from: null, to: 'c1', complete: true })
      )
      expect(store.isComplete('workspace:ws-1', 'expense')).toBe(true)
      expect(store.getCursor('workspace:ws-1')).toBe('c1')
      expect(useObjectPoolStore().get('event', 'evt-1')).toBeDefined()
    })

    it('[SYNC-G-206 property] knows per scope, collection and event what has arrived, through any run of first loads, their parts and resets', async () => {
      const SCOPES = ['workspace:ws-1', 'user:u1']
      const TYPES = ['workspace', 'member', 'event', 'expense', 'chore']
      const EVENTS = ['evt-1', 'evt-2']
      type Arrived = 'all' | { types: string[]; eventId: string | null }
      const stepArb = fc.oneof(
        fc.record({
          kind: fc.constant('first' as const),
          scope: fc.constantFrom(...SCOPES),
          types: fc.subarray(TYPES),
          eventId: fc.option(fc.constantFrom(...EVENTS)),
        }),
        fc.record({
          kind: fc.constantFrom('rest' as const, 'reset' as const),
          scope: fc.constantFrom(...SCOPES),
        })
      )
      await fc.assert(
        fc.property(fc.array(stepArb, { maxLength: 12 }), async (steps) => {
          startFreshPinia()
          const { useWebSocketStore } = await import('./websocket')
          const socket = useWebSocketStore()
          await socket.connect()
          authenticate()
          const model = new Map<string, Arrived>()
          for (const step of steps) {
            const held = model.get(step.scope)
            if (step.kind === 'first') {
              receive(
                syncMessage({
                  scope: step.scope,
                  to: null,
                  complete: false,
                  completeTypes: step.types,
                  completeEventId: step.eventId,
                })
              )
              model.set(step.scope, {
                types: step.types,
                eventId: step.eventId,
              })
            } else if (step.kind === 'rest' && held && held !== 'all') {
              receive(
                syncMessage({
                  scope: step.scope,
                  reset: false,
                  from: null,
                  complete: true,
                })
              )
              model.set(step.scope, 'all')
            } else if (step.kind === 'reset') {
              receive(syncMessage({ scope: step.scope }))
              model.set(step.scope, 'all')
            }
            for (const scope of SCOPES) {
              const arrived = model.get(scope)
              const ours = Scope.fromServer(scope, 'u1')!
              for (const type of TYPES) {
                let expected = false
                if (arrived === 'all') {
                  expected = true
                } else if (arrived) {
                  expected = arrived.types.includes(type)
                }
                expect(socket.isComplete(ours, type)).toBe(expected)
              }
              for (const eventId of EVENTS) {
                let expected = false
                if (arrived === 'all') {
                  expected = true
                } else if (arrived) {
                  expected = arrived.eventId === eventId
                }
                expect(socket.isEventComplete(ours, eventId)).toBe(expected)
              }
            }
          }
        }),
        { numRuns: 100 }
      )
    }, 30_000)

    it('[SYNC-G-204] loads the scope again from nothing when the connection drops between its parts', async () => {
      vi.useFakeTimers()
      await store.connect()
      authenticate()
      receive(
        syncMessage({
          to: null,
          complete: false,
          completeTypes: ['workspace', 'member', 'event'],
          objects: [makeEvent({ id: 'evt-1' })],
        })
      )

      const dropped = lastSocket
      dropped.onclose!(new CloseEvent('close', { code: 1006 }))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(lastSocket).not.toBe(dropped)
      lastSocket.onopen!(new Event('open'))
      authenticate()

      expect(sent('pull')).toContainEqual(
        expect.objectContaining({ scope: 'workspace:ws-1', cursor: null })
      )
      expect(store.isComplete('workspace:ws-1', 'expense')).toBe(false)
      expect(useObjectPoolStore().get('event', 'evt-1')).toBeDefined()

      receive(syncMessage({ objects: [makeExpense({ id: 'exp-1' })] }))
      expect(store.isComplete('workspace:ws-1', 'expense')).toBe(true)
      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
    })

    // Tab switches and a first mutation can each send a pull before the
    // first answer arrives; the second answer must arrive whole too
    it('[SYNC-G-320] applies both parts of a second first load', async () => {
      await store.connect()
      authenticate()
      const firstPart = {
        to: null,
        complete: false,
        completeTypes: ['workspace', 'member', 'event'],
        objects: [makeEvent({ id: 'evt-1' })],
      }
      const secondPart = {
        reset: false,
        from: null,
        complete: true,
        objects: [makeExpense({ id: 'exp-1' })],
      }
      receive(syncMessage(firstPart))
      receive(syncMessage({ ...secondPart, to: 'c1' }))

      receive(syncMessage(firstPart))
      receive(syncMessage({ ...secondPart, to: 'c2' }))

      expect(useObjectPoolStore().get('expense', 'exp-1')).toBeDefined()
      expect(store.getCursor('workspace:ws-1')).toBe('c2')
    })
  })

  it('[SYNC-G-1102] reports a change it could not apply, and a divergence', async () => {
    await store.connect()
    authenticate()
    receive(syncMessage({}))

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          {
            id: 'x',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        checksum: 'not-ours',
      })
    )
    await vi.waitFor(() =>
      expect(reporter.reportSyncEvent).toHaveBeenCalledWith('divergence', {
        scopeKind: 'workspace',
      })
    )

    expect(reporter.reportSyncEvent).toHaveBeenCalledWith('apply_failure', {
      objectType: 'hologram',
    })
  })

  it("[SYNC-G-313] checks the user's own scope by all but its notifications, which the server sends only the newest of", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.connect()
    authenticate()
    const workspace = makeWorkspace({ id: 'ws-1' })
    const notification = makeNotification({ id: 'n-1' })
    receive(
      syncMessage({
        scope: 'user:u1',
        objects: [workspace, notification],
        checksum: await checksumOf([workspace]),
      })
    )
    await vi.waitFor(() => expect(store.getCursor(Scope.personal())).toBe('c1'))
    // The check hashes with crypto.subtle, which settles on a later task
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(
      useObjectPoolStore()
        .serverObjectsIn(Scope.personal())
        .map((object) => object.id)
        .sort()
    ).toEqual(['n-1', 'ws-1'])

    expect(reporter.reportSyncEvent).not.toHaveBeenCalledWith(
      'divergence',
      expect.anything()
    )

    receive(
      syncMessage({
        scope: 'user:u1',
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [],
        checksum: await checksumOf([workspace, notification]),
      })
    )
    await vi.waitFor(() =>
      expect(reporter.reportSyncEvent).toHaveBeenCalledWith('divergence', {
        scopeKind: 'user',
      })
    )
  })

  it('[SYNC-G-1102] reports a sync message it failed to handle, and keeps going', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await store.connect()
    authenticate()

    expect(() => receive(syncMessage({ objects: null }))).not.toThrow()

    expect(reporter.reportSyncEvent).toHaveBeenCalledWith('unhandled', {
      messageType: 'sync',
    })
    expect(store.syncProblems).toEqual([
      {
        scope: 'workspace:ws-1',
        objectType: 'message',
        id: '',
        error: expect.stringContaining('TypeError'),
      },
    ])
    receive({ type: 'pong' })
    expect(store.state).toBe('authenticated')
  })

  it('[SYNC-G-1102] reports any other message it failed to handle, without blaming a data set', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await store.connect()
    authenticate()

    receive({ type: 'authenticated', userId: 'u1', workspaceIds: null })

    expect(reporter.reportSyncEvent).toHaveBeenCalledWith('unhandled', {
      messageType: 'authenticated',
    })
    expect(store.syncProblems).toEqual([])
  })

  it('[SYNC-G-1102] [SYNC-G-1101] sends its reports on the ping tick, with the backlog first', async () => {
    vi.useFakeTimers()
    await store.connect()
    authenticate()
    reporter.flushSyncReports.mockClear()
    queue.reportBacklog.mockClear()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(1)
    expect(queue.reportBacklog).toHaveBeenCalledTimes(1)
    expect(queue.reportBacklog.mock.invocationCallOrder[0]).toBeLessThan(
      reporter.flushSyncReports.mock.invocationCallOrder[0]!
    )
  })

  it("[SYNC-G-1102] sends its reports also when it can't read the queue", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    await store.connect()
    authenticate()
    reporter.flushSyncReports.mockClear()
    queue.reportBacklog.mockRejectedValueOnce(new Error('Closed'))

    await vi.advanceTimersByTimeAsync(10_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(1)
  })

  it('ignores a message that is not JSON', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.connect()

    expect(() =>
      lastSocket.onmessage!({ data: 'not json' } as MessageEvent)
    ).not.toThrow()
    expect(console.warn).toHaveBeenCalledWith(
      '[WebSocket] Invalid JSON received'
    )
  })

  // A newer server may send kinds this build has never heard of
  it('[SYNC-G-802] ignores a message kind it does not know, and syncs on', async () => {
    await store.connect()
    authenticate()

    receive({ type: 'hologram', scope: 'workspace:ws-1', objects: [{}] })
    receive(
      syncMessage({
        to: 'cursor-after',
        objects: [makeEvent({ name: 'After' })],
      })
    )

    expect(reporter.reportSyncEvent).not.toHaveBeenCalledWith(
      'unhandled',
      expect.anything()
    )
    expect(useObjectPoolStore().get('event', 'evt-1')?.name).toBe('After')
  })

  it('logs an error the server sends', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.connect()

    receive({ type: 'error', message: 'Bad request' })

    expect(console.warn).toHaveBeenCalledWith(
      '[WebSocket] Server error:',
      'Bad request'
    )
  })

  it('[SYNC-G-108] hands a session revoked elsewhere over to signing in again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await store.connect()

    receive({ type: 'session_revoked' })

    await vi.waitFor(() =>
      expect(sessionExpired.handleSessionExpired).toHaveBeenCalled()
    )
  })

  it('knows which scopes it follows', async () => {
    await store.connect()
    authenticate()

    expect(store.follows('workspace:ws-1')).toBe(true)
    expect(store.follows(Scope.personal())).toBe(true)
    expect(store.follows('workspace:ws-2')).toBe(false)
  })

  it('[SYNC-G-313] asks for a checksum of its workspace every six hours', async () => {
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()
    vi.useFakeTimers({ now: Date.now() + 6 * 60 * 60 * 1000, toFake: ['Date'] })
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    })

    document.dispatchEvent(new Event('visibilitychange'))

    expect(sent('pull')).toContainEqual(
      expect.objectContaining({ scope: 'workspace:ws-1', verify: true })
    )
  })

  it('[SYNC-G-313] resets a scope whose checksum differs from its own', async () => {
    await store.connect()
    authenticate()
    receive(syncMessage({ objects: [makeEvent({ id: 'evt-1' })] }))
    lastSocket.send.mockClear()

    receive(
      syncMessage({ from: 'c1', to: 'c2', reset: false, checksum: 'not-ours' })
    )
    await vi.waitFor(() => expect(sent('pull')).toHaveLength(1))

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'workspace:ws-1', cursor: null },
    ])
  })

  it('keeps its cursor when the checksum matches', async () => {
    await store.connect()
    authenticate()
    const event = makeEvent({ id: 'evt-1' })
    receive(syncMessage({ objects: [event] }))
    lastSocket.send.mockClear()
    const { checksumOf } = await import('@/api/checksum')

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        checksum: await checksumOf([event]),
      })
    )
    await new Promise((r) => setTimeout(r, 20))

    expect(sent('pull')).toEqual([])
    expect(store.getCursor('workspace:ws-1')).toBe('c2')
  })

  it('pulls when the tab becomes visible, at most once a minute', async () => {
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    })

    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))

    expect(sent('pull')).toHaveLength(2)
  })
})

describe('useWebSocketStore — state reset after ticket failure', () => {
  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('resets state to disconnected when ticket fetch is aborted', async () => {
    const { rawApi } = await import('@/api/client')
    const abortError = new DOMException(
      'The operation was aborted.',
      'AbortError'
    )
    vi.mocked(rawApi.post).mockRejectedValueOnce(abortError)

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()

    // State must be 'disconnected' so the next connect() attempt is not blocked
    expect(store.state).toBe('disconnected')
  })

  it('resets state to disconnected when ticket fetch throws a network error', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()

    expect(store.state).toBe('disconnected')
  })

  it('allows a subsequent connect() after ticket timeout clears state', async () => {
    const { rawApi } = await import('@/api/client')
    const abortError = new DOMException(
      'The operation was aborted.',
      'AbortError'
    )
    // First call times out, second succeeds
    vi.mocked(rawApi.post)
      .mockRejectedValueOnce(abortError)
      .mockResolvedValueOnce({ data: { ticket: 'test-ticket' }, status: 200 })

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.state).toBe('disconnected')

    // A second connect() must not be blocked by the guard — verify the ticket
    // endpoint is called again (state was 'disconnected', so connect() ran)
    vi.mocked(rawApi.post).mockClear()
    await store.connect()
    expect(vi.mocked(rawApi.post)).toHaveBeenCalledTimes(1)
  })
})

// ---- appShown after a failed connection ----------------------------

describe('useWebSocketStore — showing the app when it cannot connect', () => {
  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('shows the app when ticket fetch throws a network error', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    expect(store.appShown).toBe(false)
    await store.connect()
    expect(store.appShown).toBe(true)
  })

  it('shows the app when ticket fetch is aborted (timeout)', async () => {
    const { rawApi } = await import('@/api/client')
    const abortError = new DOMException(
      'The operation was aborted.',
      'AbortError'
    )
    vi.mocked(rawApi.post).mockRejectedValueOnce(abortError)

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    expect(store.appShown).toBe(false)
    await store.connect()
    expect(store.appShown).toBe(true)
  })

  it('does not show the app on a 401 (session expired)', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce({
      status: 401,
      message: 'Unauthorized',
    })

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.appShown).toBe(false)
  })

  it('waits for the first sync after a successful connection', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.appShown).toBe(false)
  })

  it('[SYNC-G-1013] keeps showing the app while it tries again, until the session ends', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    await store.connect()
    expect(store.appShown).toBe(true)
    store.disconnect()
    expect(store.appShown).toBe(true)

    store.$reset()
    expect(store.appShown).toBe(false)
  })
})

// ---- gitSha update-trigger tests -------------------------------------------

describe('useWebSocketStore — gitSha triggers SW update on version change', () => {
  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    registerSWMocks.checkForServiceWorkerUpdate.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('triggers a service worker update check when the gitSha changes', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))

    // First pong — sets the initial gitSha, no update triggered yet
    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'pong', gitSha: 'abc123' }),
    } as MessageEvent)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(registerSWMocks.checkForServiceWorkerUpdate).not.toHaveBeenCalled()

    // Second pong with a different gitSha — triggers the SW update check
    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'pong', gitSha: 'def456' }),
    } as MessageEvent)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(registerSWMocks.checkForServiceWorkerUpdate).toHaveBeenCalledOnce()
  })

  it('does not trigger an update when the gitSha stays the same', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))

    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'pong', gitSha: 'abc123' }),
    } as MessageEvent)
    await new Promise((resolve) => setTimeout(resolve, 0))

    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'pong', gitSha: 'abc123' }),
    } as MessageEvent)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(registerSWMocks.checkForServiceWorkerUpdate).not.toHaveBeenCalled()
  })
})

// ---- protocol version gate --------------------------------------------------

describe('useWebSocketStore — protocol version gate', () => {
  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    updateRequiredMocks.handleUpdateRequired.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('advertises the protocol version on the connect URL', async () => {
    const { PROTOCOL_VERSION } = await import('@/api/protocolVersion')
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    expect(lastSocket.url).toContain(`&v=${PROTOCOL_VERSION}`)
  })

  it('[SYNC-G-802] hands update_required messages to the update-required flow', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))

    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'update_required', minSupportedVersion: 2 }),
    } as MessageEvent)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(updateRequiredMocks.handleUpdateRequired).toHaveBeenCalledOnce()
  })
})

// ---- pong timeout / dead-connection detection -----------------------------

describe('useWebSocketStore — pong timeout', () => {
  beforeEach(() => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('[SYNC-G-1006] forces a reconnect when no pong arrives within the timeout', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))
    // Transition to authenticated so the ping interval is armed
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
    await vi.advanceTimersByTimeAsync(0)

    const firstSocket = lastSocket
    const closeSpy = vi.spyOn(firstSocket, 'close')

    // Advance 10s → ping fires and arms pong timeout
    await vi.advanceTimersByTimeAsync(10_000)
    // Advance 5s more → pong timeout fires, which calls reconnect()
    // reconnect() closes the old socket and opens a new one
    await vi.advanceTimersByTimeAsync(5_000)

    expect(closeSpy).toHaveBeenCalled()
  })

  it('[SYNC-G-1006] drops the connection as soon as the browser goes offline', async () => {
    // Without this the socket looks up until the pong watchdog fires, and
    // the command queue keeps arming retries against a dead network
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
    await vi.advanceTimersByTimeAsync(0)
    const closeSpy = vi.spyOn(lastSocket, 'close')

    window.dispatchEvent(new Event('offline'))

    expect(store.state).toBe('disconnected')
    expect(closeSpy).toHaveBeenCalled()
  })

  it('[SYNC-G-1006] pings immediately when the tab becomes visible and reconnects if no pong follows', async () => {
    // A tab that was frozen in the background can resume on a socket the
    // server has already pruned. Waiting for the next 30s interval tick
    // leaves the user staring at stale data — probe liveness right away.
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
    await vi.advanceTimersByTimeAsync(0)

    const firstSocket = lastSocket
    document.dispatchEvent(new Event('visibilitychange'))

    expect(firstSocket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: 'ping' })
    )

    // No pong within the watchdog window → reconnect closes the socket
    await vi.advanceTimersByTimeAsync(5_000)
    expect(firstSocket.close).toHaveBeenCalled()
  })

  it('does not ping on visibility change unless authenticated', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    // Socket is open but the server has not authenticated us yet
    lastSocket.onopen!(new Event('open'))

    document.dispatchEvent(new Event('visibilitychange'))

    expect(lastSocket.send).not.toHaveBeenCalled()
  })

  it('reconnects immediately when the tab becomes visible while disconnected', async () => {
    // A tab whose socket died in the background used to sit out the rest of
    // the reconnect backoff (up to ~30s) after resume, showing stale data.
    // Visibility is a user-is-back signal — reconnect right away.
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
    await vi.advanceTimersByTimeAsync(0)

    // The socket dies while backgrounded — a backoff reconnect is pending
    const firstSocket = lastSocket
    firstSocket.onclose!({ code: 1006, reason: '' } as CloseEvent)

    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)

    expect(lastSocket).not.toBe(firstSocket)

    // The pending backoff timer was cancelled along the way: when it would
    // have fired, no third socket appears
    const secondSocket = lastSocket
    await vi.advanceTimersByTimeAsync(2_500)
    expect(lastSocket).toBe(secondSocket)
  })

  it('[SYNC-G-1006] keeps a slow connection on which other messages still arrive', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
    const closeSpy = vi.spyOn(lastSocket, 'close')

    // The server answers in order, so the pong waits behind a large download
    await vi.advanceTimersByTimeAsync(12_000)
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'sync',
        scope: 'workspace:ws-1',
        reset: true,
        to: '1',
        objects: [],
        deleted: [],
      }),
    } as MessageEvent)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(closeSpy).not.toHaveBeenCalled()

    // The pong to the first ping, after 11 seconds, not to the second one
    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'pong' }),
    } as MessageEvent)
    expect(store.roundTripMs).toBe(11_000)

    // Nothing more comes, so the next ping finds out
    await vi.advanceTimersByTimeAsync(14_000)
    expect(closeSpy).toHaveBeenCalled()
  })

  it('does not force a reconnect when a pong arrives before the timeout', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onopen!(new Event('open'))
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
    await vi.advanceTimersByTimeAsync(0)

    const firstSocket = lastSocket
    const closeSpy = vi.spyOn(firstSocket, 'close')

    // Advance 10s → ping fires and arms pong timeout
    await vi.advanceTimersByTimeAsync(10_000)
    // Server replies within the timeout window
    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'pong' }),
    } as MessageEvent)
    // Advance past where the timeout would have fired — but short of the
    // next ping tick, whose (unanswered, the mock never pongs) watchdog
    // would legitimately reconnect
    await vi.advanceTimersByTimeAsync(8_000)

    expect(closeSpy).not.toHaveBeenCalled()
  })

  it('[SYNC-G-806] keeps a history of recent connects, disconnects and stalls, with times and causes', async () => {
    vi.setSystemTime(1_000)
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    const authenticate = () =>
      lastSocket.onmessage!({
        data: JSON.stringify({
          type: 'authenticated',
          userId: 'u1',
          workspaceIds: ['ws-1'],
        }),
      } as MessageEvent)
    await store.connect()
    authenticate()
    await vi.advanceTimersByTimeAsync(15_000)
    authenticate()
    lastSocket.onclose!({ code: 1006, reason: '' } as CloseEvent)

    expect(store.connectionHistory).toEqual([
      { at: 1_000, event: 'connecting', cause: 'connect' },
      { at: 1_000, event: 'connected', cause: 'authenticated' },
      { at: 16_000, event: 'stalled', cause: 'no pong' },
      { at: 16_000, event: 'connecting', cause: 'connect' },
      { at: 16_000, event: 'connected', cause: 'authenticated' },
      { at: 16_000, event: 'disconnected', cause: 'closed 1006' },
    ])
  })

  it('[SYNC-G-806] records why a connection ended: an error, going offline, no ticket', async () => {
    const { rawApi } = await import('@/api/client')
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
    lastSocket.onerror!(new Event('error'))
    await store.connect()
    window.dispatchEvent(new Event('offline'))
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))
    await store.connect()

    expect(
      store.connectionHistory
        .filter((e) => e.event === 'disconnected')
        .map((e) => e.cause)
    ).toEqual(['error', 'offline', 'no ticket'])
  })

  it('[SYNC-G-806] keeps only the most recent connection events', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    for (let i = 0; i < 60; i++) {
      await store.connect()
      lastSocket.onclose!({ code: 4000 + i, reason: '' } as CloseEvent)
    }

    expect(store.connectionHistory).toHaveLength(50)
    expect(store.connectionHistory.at(-1)).toMatchObject({
      event: 'disconnected',
      cause: 'closed 4059',
    })
    store.$reset()
    expect(store.connectionHistory).toEqual([])
  })
})

// ---- connection lifecycle ----------------------------------------------------

describe('useWebSocketStore — connection lifecycle', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let store: any
  let sockets: MockSocket[]

  beforeEach(async () => {
    installWebSocketMock()
    const Base = window.WebSocket
    sockets = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Counting = function (this: any, url: string) {
      Base.call(this, url)
      sockets.push(this as MockSocket)
    } as unknown as typeof WebSocket
    ;(Counting as unknown as { OPEN: number }).OPEN = 1
    Object.defineProperty(window, 'WebSocket', {
      value: Counting,
      writable: true,
      configurable: true,
    })
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockClear()
    const { useWebSocketStore } = await import('./websocket')
    store = useWebSocketStore()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  function authenticate(): void {
    lastSocket.onmessage!({
      data: JSON.stringify({
        type: 'authenticated',
        userId: 'u1',
        workspaceIds: ['ws-1'],
      }),
    } as MessageEvent)
  }

  async function connected(): Promise<MockSocket> {
    await store.connect()
    authenticate()
    return lastSocket
  }

  function pings(socket: MockSocket): number {
    return socket.send.mock.calls.filter(
      ([data]) => JSON.parse(data as string).type === 'ping'
    ).length
  }

  it('[SYNC-G-1002] does not connect while signed out', async () => {
    const { useAuthStore } = await import('./auth')
    vi.mocked(useAuthStore).mockReturnValueOnce({
      isAuthenticated: false,
      $reset: vi.fn(),
    } as unknown as ReturnType<typeof useAuthStore>)

    await store.connect()

    expect(sockets).toHaveLength(0)
    expect(store.state).toBe('disconnected')
  })

  it('[SYNC-G-1002] says it is connecting while it waits for a ticket', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockReturnValueOnce(new Promise(() => {}))

    void store.connect()
    await vi.advanceTimersByTimeAsync(0)

    expect(store.state).toBe('connecting')
  })

  it('[SYNC-G-1002] tries again after a ticket request that failed with nothing', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(null)

    await expect(store.connect()).resolves.toBeUndefined()

    expect(store.appShown).toBe(true)
  })

  it('[SYNC-G-1002] cancels a scheduled reconnect when asked to reconnect now', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const socket = await connected()
    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)

    store.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    lastSocket.onerror!(new Event('error'))
    await vi.advanceTimersByTimeAsync(5_000)

    expect(sockets).toHaveLength(2)
  })

  it('[SYNC-G-1002] starts one connection however often it is asked', async () => {
    await Promise.all([store.connect(), store.connect()])
    await store.connect()

    expect(sockets).toHaveLength(1)
  })

  it('[SYNC-G-1002] asks for a ticket quietly, and gives up on it after five seconds', async () => {
    const { rawApi } = await import('@/api/client')
    let signal: AbortSignal | undefined
    vi.mocked(rawApi.post).mockImplementationOnce((path, _body, options) => {
      expect(path).toBe('/auth/ws-ticket')
      expect(options).toMatchObject({ silent: true })
      signal = (options as { signal: AbortSignal }).signal
      return new Promise(() => {})
    })

    void store.connect()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(signal!.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal!.aborted).toBe(true)
  })

  it('stops the ticket timer once the ticket arrives', async () => {
    const { rawApi } = await import('@/api/client')
    let signal: AbortSignal | undefined
    vi.mocked(rawApi.post).mockImplementationOnce((_path, _body, options) => {
      signal = (options as { signal: AbortSignal }).signal
      return Promise.resolve({ data: { ticket: 't' }, status: 200 })
    })

    await store.connect()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(signal!.aborted).toBe(false)
  })

  it('connects over wss: from an https: page, ws: otherwise', async () => {
    await store.connect()
    expect(sockets[0]!.url).toMatch(/^ws:\/\//)
    store.disconnect()

    const location = window.location
    Object.defineProperty(window, 'location', {
      value: { protocol: 'https:', host: 'example.test' },
      configurable: true,
    })
    try {
      await store.connect()
    } finally {
      Object.defineProperty(window, 'location', {
        value: location,
        configurable: true,
      })
    }
    expect(sockets[1]!.url).toMatch(/^wss:\/\/example\.test\/ws\?/)
  })

  it('keeps the ticket out of the log', async () => {
    await store.connect()

    lastSocket.onopen!(new Event('open'))

    expect(console.info).toHaveBeenCalledWith(
      '[WebSocket] Connected to',
      expect.stringContaining('ticket=<redacted>&v=')
    )
  })

  it('[SYNC-G-1002] counts a socket error as disconnected, so it can connect again', async () => {
    const socket = await connected()

    socket.onerror!(new Event('error'))

    expect(store.state).toBe('disconnected')
    await store.connect()
    expect(sockets).toHaveLength(2)
  })

  it('[SYNC-G-1002] tries again after a failed ticket request, but not once the session ended', async () => {
    const { rawApi } = await import('@/api/client')
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.mocked(rawApi.post).mockRejectedValueOnce('offline')
    await store.connect()
    expect(store.appShown).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(rawApi.post).toHaveBeenCalledTimes(2)

    store.disconnect()
    vi.mocked(rawApi.post).mockClear()
    vi.mocked(rawApi.post).mockRejectedValueOnce({ status: 401 })
    await store.connect()
    store.$reset()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(rawApi.post).toHaveBeenCalledTimes(1)
    expect(store.state).toBe('disconnected')
  })

  // A refusal can be about the session before this one
  it('[SYNC-G-115] tries again after a 401 that left the user signed in', async () => {
    const { rawApi } = await import('@/api/client')
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.mocked(rawApi.post).mockRejectedValueOnce({ status: 401 })
    await store.connect()

    await vi.advanceTimersByTimeAsync(500)

    expect(rawApi.post).toHaveBeenCalledTimes(2)
  })

  it('[SYNC-G-1002] stops pinging once the socket closes', async () => {
    const socket = await connected()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pings(socket)).toBe(1)

    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(pings(socket)).toBe(1)
  })

  it('[SYNC-G-1002] ends the old connection quietly when it reconnects', async () => {
    const socket = await connected()
    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)
    const old = await connected()
    await vi.advanceTimersByTimeAsync(10_000)

    store.reconnect()
    await vi.advanceTimersByTimeAsync(0)

    expect(old.close).toHaveBeenCalled()
    expect(old.onclose).toBeNull()
    const sendsBefore = old.send.mock.calls.length
    // Short of the new connection's own timeout
    await vi.advanceTimersByTimeAsync(14_000)
    expect(old.send.mock.calls.length).toBe(sendsBefore)
    // The reconnect scheduled by the earlier close was cancelled
    expect(sockets).toHaveLength(3)
  })

  it('[SYNC-G-1002] stops everything when it disconnects', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const addDoc = vi.spyOn(document, 'addEventListener')
    const socket = await connected()
    const remove = vi.spyOn(window, 'removeEventListener')
    const removeDoc = vi.spyOn(document, 'removeEventListener')
    await vi.advanceTimersByTimeAsync(10_000)

    store.disconnect()

    expect(socket.close).toHaveBeenCalled()
    expect(socket.onclose).toBeNull()
    expect(store.state).toBe('disconnected')
    expect(store.hasSynced).toBe(false)
    for (const name of ['online', 'offline']) {
      const listener = add.mock.calls.find(([n]) => n === name)![1]
      expect(remove).toHaveBeenCalledWith(name, listener)
    }
    const visibility = addDoc.mock.calls.find(
      ([n]) => n === 'visibilitychange'
    )![1]
    expect(removeDoc).toHaveBeenCalledWith('visibilitychange', visibility)
    const sendsBefore = socket.send.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(socket.send.mock.calls.length).toBe(sendsBefore)
    expect(sockets).toHaveLength(1)
  })

  it('[SYNC-G-1002] cancels a scheduled reconnect when it disconnects', async () => {
    const socket = await connected()
    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)

    store.disconnect()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(sockets).toHaveLength(1)
  })

  async function connectWithHeldTicket() {
    const { rawApi } = await import('@/api/client')
    let arrive!: () => void
    let fail!: () => void
    const answer = new Promise<{ data: { ticket: string }; status: number }>(
      (resolve, reject) => {
        arrive = () => resolve({ data: { ticket: 'held-ticket' }, status: 200 })
        fail = () => reject(new Error('Refused'))
      }
    )
    vi.mocked(rawApi.post).mockReturnValueOnce(answer)
    void store.connect()
    await vi.waitFor(() => expect(store.state).toBe('connecting'))
    return { arrive, fail }
  }

  it('[SYNC-G-1002] opens no socket when it disconnects before its ticket arrives', async () => {
    const ticket = await connectWithHeldTicket()

    store.disconnect()
    ticket.arrive()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(sockets).toHaveLength(0)
    expect(store.state).toBe('disconnected')
  })

  it('[SYNC-G-1002] does not try again when its ticket fails after it disconnected', async () => {
    const { rawApi } = await import('@/api/client')
    const ticket = await connectWithHeldTicket()

    store.disconnect()
    ticket.fail()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(rawApi.post).toHaveBeenCalledTimes(1)
    expect(store.appShown).toBe(false)
  })

  it('[SYNC-G-1002] stays disconnected when it disconnects as soon as it starts connecting', async () => {
    void store.connect()

    store.disconnect()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(sockets).toHaveLength(0)
    expect(store.state).toBe('disconnected')
  })

  it('[SYNC-G-1002] opens one socket when it reconnects before its ticket arrives', async () => {
    const ticket = await connectWithHeldTicket()

    store.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    ticket.arrive()
    await vi.advanceTimersByTimeAsync(0)

    expect(sockets).toHaveLength(1)
    expect(sockets[0]!.url).toContain('ticket=test-ticket')
  })

  // A browser reports an error on a socket closed while it is still opening
  it('[SYNC-G-1002] keeps connecting when the socket it gave up reports an error', async () => {
    await store.connect()
    const givenUp = lastSocket
    givenUp.close.mockImplementation(() => {
      setTimeout(() => givenUp.onerror?.(new Event('error')), 0)
    })
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockReturnValueOnce(new Promise(() => {}))

    store.reconnect()
    await vi.advanceTimersByTimeAsync(10)

    expect(store.state).toBe('connecting')
  })

  it('[SYNC-G-1006] tries again when the server has not authenticated it after fifteen seconds', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    await store.connect()
    const silent = lastSocket

    await vi.advanceTimersByTimeAsync(14_999)
    expect(store.state).toBe('connecting')
    await vi.advanceTimersByTimeAsync(1)
    expect(store.state).toBe('disconnected')
    expect(silent.close).toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    expect(sockets).toHaveLength(2)
    expect(store.state).toBe('connecting')
  })

  it('[SYNC-G-1006] keeps a connection the server authenticated in time', async () => {
    await store.connect()
    await vi.advanceTimersByTimeAsync(10_000)
    authenticate()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(store.state).toBe('authenticated')
    expect(sockets).toHaveLength(1)
  })

  it('[SYNC-G-1002] does not try again when it disconnects before it is authenticated', async () => {
    await store.connect()

    store.disconnect()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(sockets).toHaveLength(1)
    expect(store.connectionHistory).toHaveLength(1)
  })

  it('[SYNC-G-1006] gives each attempt its own fifteen seconds', async () => {
    await store.connect()
    await vi.advanceTimersByTimeAsync(10_000)
    store.reconnect()

    await vi.advanceTimersByTimeAsync(14_999)
    expect(store.state).toBe('connecting')
    expect(sockets).toHaveLength(2)
  })

  it('[SYNC-G-1006] keeps a new connection when the one before it failed without closing', async () => {
    await store.connect()
    const failed = lastSocket
    failed.onerror!(new Event('error'))
    await vi.advanceTimersByTimeAsync(10_000)
    await connected()

    await vi.advanceTimersByTimeAsync(6_000)

    expect(store.state).toBe('authenticated')
    expect(sockets).toHaveLength(2)
    expect(failed.close).toHaveBeenCalled()
  })

  it('[SYNC-G-1108] waits longer each time the server does not authenticate it', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    await store.connect()

    for (const backoff of [1_000, 2_000, 4_000]) {
      const attempts = sockets.length
      await vi.advanceTimersByTimeAsync(15_000 + backoff - 1)
      expect(sockets).toHaveLength(attempts)
      await vi.advanceTimersByTimeAsync(1)
      expect(sockets).toHaveLength(attempts + 1)
    }
  })

  it('[SYNC-G-806] records that the server did not authenticate it', async () => {
    await store.connect()

    await vi.advanceTimersByTimeAsync(15_000)

    expect(store.connectionHistory.at(-1)).toMatchObject({
      event: 'stalled',
      cause: 'not authenticated',
    })
  })

  it('[SYNC-G-1108] waits no longer after disconnecting for the attempts that failed before it', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const { rawApi } = await import('@/api/client')
    for (let attempt = 1; attempt <= 6; attempt++) {
      vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Refused'))
    }
    await store.connect()
    // The fifth attempt fails after 1 + 2 + 4 + 8 seconds
    await vi.advanceTimersByTimeAsync(15_000)
    expect(rawApi.post).toHaveBeenCalledTimes(5)

    store.disconnect()
    await store.connect()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(rawApi.post).toHaveBeenCalledTimes(7)
    expect(sockets).toHaveLength(1)
  })

  it('[SYNC-G-1002] listens for the network and the tab once per connection', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const addDoc = vi.spyOn(document, 'addEventListener')
    const removeDoc = vi.spyOn(document, 'removeEventListener')

    await store.connect()

    for (const name of ['online', 'offline']) {
      const listener = add.mock.calls.find(([n]) => n === name)![1]
      expect(remove).toHaveBeenCalledWith(name, listener)
    }
    const visibility = addDoc.mock.calls.find(
      ([n]) => n === 'visibilitychange'
    )![1]
    expect(removeDoc).toHaveBeenCalledWith('visibilitychange', visibility)
  })

  it('[SYNC-G-305] forgets which workspace scopes it pulled when it connects again', async () => {
    const socket = await connected()
    store.openWorkspace('ws-2')
    await vi.waitFor(() =>
      expect(socket.send.mock.calls.join()).toContain('"workspace:ws-2"')
    )
    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)
    const next = await connected()
    next.send.mockClear()

    store.openWorkspace('ws-3')

    const unfollowed = next.send.mock.calls
      .map(([data]) => JSON.parse(data as string))
      .filter((message) => message.type === 'unfollow')
      .map((message) => message.scope)
    expect(unfollowed).not.toContain('workspace:ws-2')
  })
})

// ---- the rest of the store ---------------------------------------------------

describe('useWebSocketStore — while connected', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let store: any
  const listeners = new Map<string, () => void>()

  beforeEach(async () => {
    installWebSocketMock()
    startFreshPinia()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ now: 1_000_000_000 })
    listeners.clear()
    const remember = (name: string, listener: unknown) => {
      listeners.set(name, listener as () => void)
    }
    const addWindow = window.addEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation(
      (name: string, listener: unknown) => remember(name, listener)
    )
    vi.spyOn(document, 'addEventListener').mockImplementation(
      (name: string, listener: unknown) => remember(name, listener)
    )
    void addWindow
    queue.processQueue.mockClear()
    reporter.flushSyncReports.mockClear()
    const { useWebSocketStore } = await import('./websocket')
    store = useWebSocketStore()
  })

  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    })
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  function receive(message: Record<string, unknown>): void {
    lastSocket.onmessage!({ data: JSON.stringify(message) } as MessageEvent)
  }

  // The server answers every ping, so the watchdog never reconnects
  async function connected(): Promise<MockSocket> {
    await store.connect()
    const socket = lastSocket
    socket.send.mockImplementation((data: string) => {
      if (JSON.parse(data).type === 'ping') {
        queueMicrotask(() =>
          socket.onmessage?.({
            data: JSON.stringify({ type: 'pong' }),
          } as MessageEvent)
        )
      }
    })
    receive({ type: 'authenticated', userId: 'u1', workspaceIds: ['ws-1'] })
    return socket
  }

  // Mocked stores get their default back after the test
  async function viewing(
    currentWorkspaceId: string | null,
    initialize = vi.fn()
  ) {
    const { useWorkspaceStore } = await import('./workspace')
    const original = vi.mocked(useWorkspaceStore).getMockImplementation()!
    onTestFinished(() => {
      vi.mocked(useWorkspaceStore).mockImplementation(original)
    })
    vi.mocked(useWorkspaceStore).mockReturnValue({
      currentWorkspaceId,
      initialize,
      markLost: losses.markLost,
      markDropped: losses.markDropped,
      markRegained: losses.markRegained,
      isYours: losses.isYours,
    } as unknown as ReturnType<typeof useWorkspaceStore>)
  }

  async function signedOut() {
    const { useAuthStore } = await import('./auth')
    const original = vi.mocked(useAuthStore).getMockImplementation()!
    onTestFinished(() => {
      vi.mocked(useAuthStore).mockImplementation(original)
    })
    vi.mocked(useAuthStore).mockReturnValue({
      isAuthenticated: false,
      $reset: vi.fn(),
    } as unknown as ReturnType<typeof useAuthStore>)
  }

  function sentBy(socket: MockSocket, type: string) {
    return socket.send.mock.calls
      .map(([data]) => JSON.parse(data as string))
      .filter((message) => message.type === type)
  }

  function visibility(state: 'visible' | 'hidden'): void {
    Object.defineProperty(document, 'visibilityState', {
      value: state,
      configurable: true,
    })
    listeners.get('visibilitychange')!()
  }

  function pull(overrides: Record<string, unknown>) {
    return {
      type: 'sync',
      scope: 'workspace:ws-1',
      from: null,
      to: 'c1',
      reset: true,
      syncedAt: '2026-07-12T10:00:00.000Z',
      objects: [],
      deleted: [],
      ...overrides,
    }
  }

  // Its data hasn't come in yet, so a page can't call it empty
  it.each([['ws-1'], [null]])(
    'is not synced when the server moves the user from %s to another workspace',
    async (from) => {
      await connected()
      receive(pull({}))
      expect(store.hasSynced).toBe(true)
      const { useWorkspaceStore } = await import('./workspace')
      const movesToBeta = vi.fn(() => {
        useWorkspaceStore().currentWorkspaceId = 'ws-2'
      })
      await viewing(from, movesToBeta)

      receive({ type: 'authenticated', userId: 'u1', workspaceIds: ['ws-2'] })

      expect(store.hasSynced).toBe(false)
    }
  )

  it('[SYNC-G-1013] shows the app from its first sync, also while another workspace loads', async () => {
    await viewing('ws-1')
    await connected()
    expect(store.appShown).toBe(false)
    receive(pull({}))
    expect(store.appShown).toBe(true)

    store.openWorkspace('ws-2')

    expect(store.appShown).toBe(true)
  })

  it("is synced once the user's own data leaves them no workspace", async () => {
    await connected()
    await viewing(null)
    expect(store.hasSynced).toBe(false)

    receive(pull({ scope: 'user:u1' }))

    expect(store.hasSynced).toBe(true)
  })

  it('[SYNC-G-1005] [SYNC-G-1007] counts a data set caught up once it has synced on this connection', async () => {
    await connected()
    expect(store.caughtUpScopes).toEqual([])

    receive(pull({ scope: 'workspace:ws-1', complete: false }))
    expect(store.caughtUpScopes).toEqual([])

    receive(pull({ scope: 'workspace:ws-1', to: 'c2' }))
    receive(pull({ scope: 'user:u1', to: 'c3' }))
    expect(new Set(store.caughtUpScopes)).toEqual(
      new Set(['workspace:ws-1', 'personal'])
    )

    receive({ type: 'authenticated', userId: 'u1', workspaceIds: ['ws-1'] })
    expect(store.caughtUpScopes).toEqual([])
  })

  it('[SYNC-G-1005] never counts a scope it does not know as caught up', async () => {
    await connected()

    receive(pull({ scope: 'bogus:x', to: 'c2' }))

    expect(store.caughtUpScopes).toEqual([])
  })

  it('starts out with nothing', () => {
    expect(store.caughtUpScopes).toEqual([])
    expect(store.appShown).toBe(false)
    expect(store.isComplete('workspace:ws-1')).toBe(false)
    expect(store.userId).toBeNull()
  })

  it('knows its user, starts the workspace store and drains the queue once authenticated', async () => {
    const initialize = vi.fn()
    await viewing('ws-1', initialize)

    await connected()
    await vi.advanceTimersByTimeAsync(0)

    expect(store.userId).toBe('u1')
    expect(initialize).toHaveBeenCalledWith(['ws-1'])
    expect(queue.processQueue).toHaveBeenCalled()
  })

  it('[SYNC-G-1002] reconnects when the network comes back, unless it is already connected', async () => {
    const socket = await connected()
    listeners.get('online')!()
    await vi.advanceTimersByTimeAsync(0)
    expect(lastSocket).toBe(socket)

    socket.onerror!(new Event('error'))
    listeners.get('online')!()
    await vi.advanceTimersByTimeAsync(0)

    expect(lastSocket).not.toBe(socket)
  })

  it('[SYNC-G-1002] drops the socket when the network goes, and tries again later', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const socket = await connected()

    listeners.get('offline')!()
    expect(socket.close).toHaveBeenCalled()
    expect(socket.onclose).toBeNull()
    expect(store.state).toBe('disconnected')

    await vi.advanceTimersByTimeAsync(500)
    expect(lastSocket).not.toBe(socket)
  })

  it('keeps one reconnect going when the network goes twice', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const socket = await connected()
    listeners.get('offline')!()
    listeners.get('offline')!()
    await vi.advanceTimersByTimeAsync(1_000)
    const attempt = lastSocket
    expect(attempt).not.toBe(socket)

    attempt.onclose!({ code: 1006 } as CloseEvent)
    await vi.advanceTimersByTimeAsync(1_500)

    expect(lastSocket).toBe(attempt)
  })

  it('[SYNC-G-1108] does not push the reconnect back when the network goes twice', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const socket = await connected()

    listeners.get('offline')!()
    listeners.get('offline')!()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(lastSocket).not.toBe(socket)
  })

  it('[SYNC-G-1002] checks the connection when the tab comes back, and nothing while hidden', async () => {
    const socket = await connected()
    socket.send.mockClear()

    visibility('hidden')
    expect(socket.send).not.toHaveBeenCalled()

    visibility('visible')
    expect(sentBy(socket, 'ping')).toHaveLength(1)
    expect(sentBy(socket, 'pull').length).toBeGreaterThan(0)
  })

  it('[SYNC-G-312] pulls on becoming visible again a minute later, to the millisecond', async () => {
    const socket = await connected()
    visibility('visible')
    socket.send.mockClear()

    await vi.advanceTimersByTimeAsync(59_999 - 50_000)
    vi.setSystemTime(Date.now() + 50_000)
    visibility('visible')
    expect(sentBy(socket, 'pull')).toHaveLength(0)

    vi.setSystemTime(Date.now() + 1)
    visibility('visible')
    expect(sentBy(socket, 'pull').length).toBeGreaterThan(0)
  })

  it('[SYNC-G-1002] leaves a connection under way alone when the tab comes back', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockReturnValueOnce(new Promise(() => {}))
    const connecting = store.connect()
    void connecting
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(rawApi.post).mockClear()

    visibility('visible')
    await vi.advanceTimersByTimeAsync(0)

    expect(rawApi.post).not.toHaveBeenCalled()
  })

  it('[SYNC-G-1002] reconnects at once when the tab comes back to a dropped connection', async () => {
    const socket = await connected()
    socket.onerror!(new Event('error'))

    visibility('visible')
    await vi.advanceTimersByTimeAsync(0)

    expect(lastSocket).not.toBe(socket)
  })

  it('[SYNC-G-1002] measures how long the server takes to answer a ping', async () => {
    const socket = await connected()
    socket.send.mockReset()
    receive({ type: 'pong' })
    expect(store.roundTripMs).toBeNull()

    visibility('visible')
    await vi.advanceTimersByTimeAsync(120)
    receive({ type: 'pong' })

    expect(store.roundTripMs).toBe(120)
  })

  it('[SYNC-G-1002] remembers when it last heard from the server, whatever the message', async () => {
    await connected()
    await vi.advanceTimersByTimeAsync(5_000)
    receive({ type: 'pong' })
    expect(store.lastContactAt).toBe(Date.now())

    await vi.advanceTimersByTimeAsync(5_000)
    receive({ type: 'no_such_kind' })

    expect(store.lastContactAt).toBe(Date.now())
  })

  it('keeps the version it knows when a pong names none', async () => {
    await connected()
    receive({ type: 'pong', gitSha: 'abc' })

    receive({ type: 'pong' })

    expect(store.gitSha).toBe('abc')
  })

  it('[SYNC-G-1002] watches only the latest ping', async () => {
    const socket = await connected()
    socket.send.mockReset()
    visibility('visible')
    await vi.advanceTimersByTimeAsync(1_000)
    visibility('visible')
    await vi.advanceTimersByTimeAsync(1_000)
    receive({ type: 'pong' })

    await vi.advanceTimersByTimeAsync(5_000)

    expect(lastSocket).toBe(socket)
  })

  it('sends nothing without an open socket', async () => {
    expect(() => store.openWorkspace('ws-2')).not.toThrow()

    const socket = await connected()
    socket.readyState = 3
    socket.send.mockClear()
    store.openWorkspace('ws-2')

    expect(socket.send).not.toHaveBeenCalled()
  })

  it('[SYNC-G-305] stops following each workspace it leaves, once', async () => {
    const socket = await connected()
    store.openWorkspace('ws-2')
    await vi.advanceTimersByTimeAsync(0)

    store.leaveWorkspace('ws-2')
    store.leaveWorkspace('ws-2')

    expect(sentBy(socket, 'unfollow')).toEqual([
      { type: 'unfollow', scope: 'workspace:ws-2' },
    ])
  })

  it('[SYNC-G-1108] waits a jittered, growing, capped while before reconnecting', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const socket = await connected()

    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)
    await vi.advanceTimersByTimeAsync(998)
    expect(lastSocket).toBe(socket)
    await vi.advanceTimersByTimeAsync(2)
    expect(lastSocket).not.toBe(socket)

    const second = lastSocket
    second.onclose!({ code: 1006, reason: '' } as CloseEvent)
    await vi.advanceTimersByTimeAsync(1_997)
    expect(lastSocket).toBe(second)
    await vi.advanceTimersByTimeAsync(2)
    expect(lastSocket).not.toBe(second)
  })

  it('[SYNC-G-1002] does not reconnect once signed out', async () => {
    const socket = await connected()
    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)
    await signedOut()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(lastSocket).toBe(socket)
  })

  it('[SYNC-G-1102] sends its reports soon after connecting, under its client', async () => {
    store.setClientId('client-1')
    await connected()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledWith('client-1')
  })

  it('[SYNC-G-1102] sends its reports once a minute, also when it reconnects', async () => {
    const socket = await connected()
    await vi.advanceTimersByTimeAsync(10_000)
    socket.onclose!({ code: 1006, reason: '' } as CloseEvent)
    await connected()

    await vi.advanceTimersByTimeAsync(50_000)
    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(2)
  })

  it('[SYNC-G-1102] keeps sending its reports when the clock is set back', async () => {
    await connected()
    await vi.advanceTimersByTimeAsync(10_000)
    vi.setSystemTime(Date.now() - 60 * 60_000)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(2)
  })

  it('[SYNC-G-1102] sends its reports on the first tick after the device slept', async () => {
    await connected()
    await vi.advanceTimersByTimeAsync(10_000)
    vi.setSystemTime(Date.now() + 60 * 60_000)

    await vi.advanceTimersByTimeAsync(10_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(2)
  })

  it('[SYNC-G-1102] sends the reports of a new session soon after connecting', async () => {
    await connected()
    await vi.advanceTimersByTimeAsync(10_000)
    store.$reset()
    await connected()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(2)
  })

  it('[SYNC-G-312] pulls on a quiet minute, to the millisecond of the tick', async () => {
    const socket = await connected()
    socket.send.mockClear()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(sentBy(socket, 'pull').length).toBeGreaterThan(0)
  })

  it('[SYNC-G-403] tells the server a new client at once, and only a new one', async () => {
    const socket = await connected()
    socket.send.mockClear()

    store.setClientId('client-1')
    store.setClientId('client-1')

    expect(
      sentBy(socket, 'pull').filter((p) => p.scope === 'user:u1')
    ).toHaveLength(1)
  })

  it('names a client set before authenticating only in the first pulls', async () => {
    await store.connect()
    lastSocket.send.mockClear()

    store.setClientId('client-1')
    expect(lastSocket.send).not.toHaveBeenCalled()
    receive({ type: 'authenticated', userId: 'u1', workspaceIds: ['ws-1'] })

    expect(sentBy(lastSocket, 'pull')[0]).toMatchObject({
      clientId: 'client-1',
    })
  })

  it('[SYNC-G-313] verifies every scope it follows, six hours after it last did', async () => {
    const socket = await connected()
    const verified = () =>
      sentBy(socket, 'pull').filter((p) => p.verify === true)

    // Quiet pulls every minute do not push the verification back
    for (let hour = 0; hour < 6; hour++) {
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1_000)
      expect(verified()).toEqual([])
      await vi.advanceTimersByTimeAsync(1_000)
    }

    expect(
      verified()
        .map((p) => p.scope)
        .sort()
    ).toEqual(['user:u1', 'workspace:ws-1'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(verified()).toHaveLength(2)
  })

  it('[SYNC-G-313] does not move the verification on when it authenticates again', async () => {
    const socket = await connected()
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000)
    receive({ type: 'authenticated', userId: 'u1', workspaceIds: ['ws-1'] })

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(sentBy(socket, 'pull').filter((p) => p.verify === true)).not.toEqual(
      []
    )
  })

  it('[SYNC-G-313] checks the workspace in view against the server on request', async () => {
    const socket = await connected()
    socket.send.mockClear()

    store.verifyWorkspace()

    expect(sentBy(socket, 'pull')).toEqual([
      expect.objectContaining({ scope: 'workspace:ws-1', verify: true }),
    ])
  })

  it('verifies nothing on request when no workspace is in view', async () => {
    await viewing(null)
    const socket = await connected()
    socket.send.mockClear()

    store.verifyWorkspace()
    store.rebuildFromServer()

    expect(sentBy(socket, 'pull').map((p) => p.scope)).toEqual(['user:u1'])
  })

  it('follows no scope of its own before it knows the user', async () => {
    await store.connect()
    lastSocket.send.mockClear()

    store.rebuildFromServer()

    expect(sentBy(lastSocket, 'pull').map((p) => p.scope)).toEqual([
      'workspace:ws-1',
    ])
  })

  it('[SYNC-G-313] leaves a scope alone while local work is unconfirmed', async () => {
    const socket = await connected()
    receive(pull({}))
    vi.spyOn(useObjectPoolStore(), 'hasUnconfirmedWork').mockReturnValue(true)
    socket.send.mockClear()

    receive(pull({ from: 'c1', to: 'c2', reset: false, checksum: 'differs' }))
    await vi.advanceTimersByTimeAsync(0)

    expect(sentBy(socket, 'pull')).toEqual([])
  })

  it('[SYNC-G-317] records a change of an unknown type that arrives in a reset', async () => {
    await connected()

    receive(
      pull({
        objects: [
          {
            id: 'x-1',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
    )

    expect(store.possiblyStale).toBe(true)
  })

  it('[SYNC-G-317] clears the problems of only the scope that was reset', async () => {
    await connected()
    const hologram = {
      id: 'x-1',
      objectType: 'hologram',
      updatedAt: '2026-01-01T00:00:00Z',
    }
    receive(pull({ objects: [hologram] }))
    receive(pull({ scope: 'user:u1', to: 'u-c1', objects: [hologram] }))

    receive(pull({ to: 'c2' }))

    expect(store.syncProblems).toEqual([
      expect.objectContaining({ scope: Scope.personal() }),
    ])
  })

  it('[SYNC-G-317] keeps problems through later messages that are not resets', async () => {
    await connected()
    receive(pull({}))
    receive(
      pull({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          {
            id: 'x-1',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
    )

    receive(pull({ from: 'c2', to: 'c3', reset: false }))

    expect(store.possiblyStale).toBe(true)
  })

  it('[SYNC-G-317] keeps an object of an unknown type out of the pool', async () => {
    await connected()

    receive(
      pull({
        objects: [
          {
            id: 'x-1',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
    )

    expect(
      useObjectPoolStore()
        .serverObjectsIn(Scope.workspace('ws-1'))
        .map((o) => o.id)
    ).toEqual([])
  })

  it('[SYNC-G-317] keeps the rest of a scope when a merge cannot apply whole', async () => {
    await connected()
    receive(pull({ objects: [makeEvent({ id: 'evt-keep' })] }))
    const pool = useObjectPoolStore()
    const apply = pool.applyUpdate.bind(pool)
    vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
      if (update.kind === 'merge' && update.objects?.length) {
        throw new Error('apply failed')
      }
      apply(scope, update)
    })

    receive(
      pull({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [makeEvent({ id: 'evt-bad' })],
      })
    )
    await vi.advanceTimersByTimeAsync(0)

    expect(pool.get('event', 'evt-keep')).toBeDefined()
  })

  it('[SYNC-G-317] leaves exactly the arriving objects after a reset that could not apply whole', async () => {
    await connected()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'evt-old' })], {
      scope: Scope.workspace('ws-1'),
    })
    const apply = pool.applyUpdate.bind(pool)
    let failed = false
    vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
      if (update.kind === 'replace' && update.objects.length > 0 && !failed) {
        failed = true
        throw new Error('apply failed')
      }
      apply(scope, update)
    })

    receive(pull({ objects: [makeEvent({ id: 'evt-new' })] }))
    await vi.advanceTimersByTimeAsync(0)

    expect(
      pool.serverObjectsIn(Scope.workspace('ws-1')).map((o) => o.id)
    ).toEqual(['evt-new'])
  })

  it("[SYNC-G-314] takes in others' changes at once while its own wait or keep failing", async () => {
    await connected()
    receive(
      pull({
        objects: [
          makeEvent({ id: 'evt-1', name: 'Mine, before' }),
          makeEvent({ id: 'evt-2', name: 'Theirs, before' }),
        ],
      })
    )
    const pool = useObjectPoolStore()
    pool.addPending('event', 'evt-1', { name: 'Mine, waiting' })

    receive(
      pull({
        reset: false,
        from: 'c1',
        to: 'c2',
        objects: [
          makeEvent({
            id: 'evt-2',
            name: 'Theirs, after',
            updatedAt: '2099-01-01T00:00:00.000Z',
          }),
          makeEvent({
            id: 'evt-1',
            description: 'Theirs too',
            name: 'Mine, before',
            updatedAt: '2099-01-01T00:00:00.000Z',
          }),
        ],
      })
    )

    expect(pool.get('event', 'evt-2')?.name).toBe('Theirs, after')
    expect(pool.get('event', 'evt-1')).toMatchObject({
      name: 'Mine, waiting',
      description: 'Theirs too',
    })
    expect(store.getCursor('workspace:ws-1')).toBe('c2')
  })

  it('[SYNC-G-317] keeps a pending change to an object a reset that could not apply whole brings again', async () => {
    await connected()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ id: 'evt-1', name: 'Theirs' })], {
      scope: Scope.workspace('ws-1'),
    })
    pool.addPending('event', 'evt-1', { name: 'Mine' })
    const apply = pool.applyUpdate.bind(pool)
    vi.spyOn(pool, 'applyUpdate').mockImplementation((scope, update) => {
      if (update.objects?.some((o) => o.id === 'evt-bad')) {
        throw new Error('apply failed')
      }
      apply(scope, update)
    })

    receive(
      pull({
        objects: [
          makeEvent({ id: 'evt-1', name: 'Theirs' }),
          makeEvent({ id: 'evt-bad' }),
        ],
      })
    )

    expect(pool.get('event', 'evt-1')?.name).toBe('Mine')
  })

  it('[SYNC-G-206] keeps what another scope already brought when one completes', async () => {
    await connected()
    receive(
      pull({
        scope: 'user:u1',
        to: null,
        complete: false,
        completeTypes: ['workspace'],
      })
    )
    receive(pull({ to: null, complete: false }))

    receive(pull({ to: 'c1', reset: false }))

    expect(store.isComplete(Scope.personal(), 'workspace')).toBe(true)
  })

  it('counts a scope restored from the cache as loaded', () => {
    store.restoreScope({ scope: Scope.workspace('ws-1'), cursor: 'cached' })

    expect(store.isComplete('workspace:ws-1')).toBe(true)
  })

  it('pulls a scope on request', async () => {
    const socket = await connected()
    socket.send.mockClear()

    store.pullScope('workspace:ws-9')

    expect(sentBy(socket, 'pull')).toEqual([
      expect.objectContaining({ scope: 'workspace:ws-9' }),
    ])
  })

  it("lists its cursors by this client's scopes", async () => {
    await connected()
    receive(pull({ to: 'c1' }))
    receive(pull({ scope: 'user:u1', to: 'c2' }))

    expect(store.cursorEntries()).toEqual([
      [Scope.personal(), 'c2'],
      [Scope.workspace('ws-1'), 'c1'],
    ])
  })

  it.each(['user:u2', 'hadron:h1'])(
    'leaves out a message for %s, which is not a scope of this user',
    async (scope) => {
      const { useObjectPoolStore } = await import('./objectPool')
      await connected()

      receive(pull({ scope, to: 'c1', objects: [makeEvent()] }))

      expect(useObjectPoolStore().getAll('event')).toEqual([])
      expect(store.cursorEntries()).toEqual([])
    }
  )

  it('restores sync times from the cache', () => {
    store.restoreScope({
      scope: Scope.workspace('ws-1'),
      syncedAt: '2026-07-12T10:00:00.000Z',
    })

    expect(store.getSyncedAt('ws-1')).toBe('2026-07-12T10:00:00.000Z')
  })

  it('[SYNC-G-115] forgets everything on a reset', async () => {
    const socket = await connected()
    useObjectPoolStore().importObjects(
      [makeWorkspace({ id: 'ws-2', name: 'Beta' })],
      { scope: Scope.personal() }
    )
    receive(
      pull({
        objects: [
          {
            id: 'x-1',
            objectType: 'hologram',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
    )
    receive({ type: 'sync_error', scope: 'workspace:ws-2' })

    store.$reset()

    expect(socket.close).toHaveBeenCalled()
    expect(store.getSyncedAt('ws-1')).toBeUndefined()
    expect(store.syncProblems).toEqual([])
    expect(store.isComplete('workspace:ws-1')).toBe(false)
  })
})
