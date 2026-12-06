import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from './objectPool'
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
  makeMember,
} from '@/test/factories'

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

vi.mock('./auth', () => ({
  useAuthStore: vi.fn(() => ({ isAuthenticated: true, $reset: vi.fn() })),
}))

vi.mock('./workspace', () => ({
  useWorkspaceStore: vi.fn(() => ({
    currentWorkspaceId: 'ws-1',
    initialize: vi.fn(),
  })),
  WORKSPACE_ID_STORAGE_KEY: 'current_workspace_id',
}))

vi.mock('./commandQueue', () => ({
  useCommandQueueStore: vi.fn(() => ({ processQueue: vi.fn() })),
}))

vi.mock('@/api/swUpdate', () => ({
  checkForServiceWorkerUpdate: registerSWMocks.checkForServiceWorkerUpdate,
}))

const updateRequiredMocks = vi.hoisted(() => ({
  handleUpdateRequired: vi.fn(),
}))

vi.mock('@/api/updateRequired', () => ({
  handleUpdateRequired: updateRequiredMocks.handleUpdateRequired,
}))

const reporter = vi.hoisted(() => ({
  reportSyncEvent: vi.fn(),
  flushSyncReports: vi.fn(async () => {}),
}))
vi.mock('@/api/syncReporter', () => reporter)

vi.mock('@/router', () => ({
  default: { push: vi.fn() },
}))

// ---- Helpers ---------------------------------------------------------------

/** Send a broadcast-delete message through the WebSocket mock. */
function sendDeleteBroadcast(objectType: string, id: string): void {
  lastSocket.onmessage!({
    data: JSON.stringify({
      type: 'broadcast',
      workspaceId: 'ws-1',
      action: 'delete',
      data: { deleted: [{ objectType, id }] },
    }),
  } as MessageEvent)
}

// ---- Online event listener lifecycle tests ---------------------------------

describe('useWebSocketStore — online listener lifecycle', () => {
  let addSpy: ReturnType<typeof vi.spyOn>
  let removeSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    installWebSocketMock()
    setActivePinia(createPinia())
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
    store.disconnect()

    // Grab the handler that was registered and removed
    const addedHandler = addSpy.mock.calls.find(
      ([type]: [string]) => type === 'online'
    )![1] as EventListener

    // Manually invoke it as if the browser fired the event
    addedHandler(new Event('online'))

    // State should remain disconnected — no reconnect was triggered
    expect(store.state).toBe('disconnected')
  })
})

// ---- Connection logging tests ----------------------------------------------

describe('useWebSocketStore — connection logging', () => {
  beforeEach(() => {
    installWebSocketMock()
    setActivePinia(createPinia())
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('logs info on open', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    lastSocket.onopen!(new Event('open'))

    expect(console.info).toHaveBeenCalledWith(
      '[WebSocket] Connected to',
      expect.stringContaining('ticket=<redacted>')
    )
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

  it('includes reconnect attempt count in close log', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()

    const closeEvent = new CloseEvent('close', { code: 1001 })
    lastSocket.onclose!(closeEvent)

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('reconnect attempt: 1')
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
    setActivePinia(createPinia())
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
    setActivePinia(createPinia())

    // Connect so the socket's onmessage handler is set up
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()
    await store.connect()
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

    sendDeleteBroadcast('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('attendance', 'att-1')).toBeUndefined()
  })

  it('deleting an event cascades to expense', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent(), makeExpense()], {
      scope: Scope.workspace('test'),
    })

    sendDeleteBroadcast('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('expense', 'exp-1')).toBeUndefined()
  })

  it('deleting an event cascades to settlement and its transfers', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeEvent(), makeSettlement(), makeSettlementTransfer()],
      { scope: Scope.workspace('test') }
    )

    sendDeleteBroadcast('event', 'evt-1')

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

    sendDeleteBroadcast('event', 'evt-1')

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

    sendDeleteBroadcast('settlement', 'settle-1')

    expect(pool.get('settlement', 'settle-1')).toBeUndefined()
    expect(pool.get('settlementTransfer', 'transfer-1')).toBeUndefined()
  })

  it('deleting a choreRoster cascades to chore and choreAssignment', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [makeChoreRoster(), makeChore(), makeChoreAssignment()],
      { scope: Scope.workspace('test') }
    )

    sendDeleteBroadcast('choreRoster', 'roster-1')

    expect(pool.get('choreRoster', 'roster-1')).toBeUndefined()
    expect(pool.get('chore', 'chore-1')).toBeUndefined()
    expect(pool.get('choreAssignment', 'assign-1')).toBeUndefined()
  })

  it('deleting a chore cascades to choreAssignment', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeChore(), makeChoreAssignment()], {
      scope: Scope.workspace('test'),
    })

    sendDeleteBroadcast('chore', 'chore-1')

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

    sendDeleteBroadcast('event', 'evt-1')

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.get('attendance', 'att-1')).toBeUndefined()
    expect(pool.get('event', 'evt-2')).toBeDefined()
    expect(pool.get('attendance', 'att-2')).toBeDefined()
  })

  it('handles cascade delete when there are no children', () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })

    expect(() => sendDeleteBroadcast('event', 'evt-1')).not.toThrow()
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

    sendDeleteBroadcast('event', 'evt-1')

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

// ---- sync scope routing tests -----------------------------------------------

describe('useWebSocketStore — sync scope routing', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let store: any

  beforeEach(async () => {
    installWebSocketMock()
    setActivePinia(createPinia())
    const { useWebSocketStore } = await import('./websocket')
    store = useWebSocketStore()
    await store.connect()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
  })

  function sendSync(data: Record<string, unknown>): void {
    lastSocket.onmessage!({
      data: JSON.stringify({ type: 'sync', data }),
    } as MessageEvent)
  }

  // A full sync that lands mid-switch (or via the new-member bootstrap) is
  // for a workspace other than the one the user is looking at. Routing it
  // by "current workspace at receive time" replaces the wrong scope.
  it('routes a workspace sync by the workspaceId on the payload, not the current workspace', () => {
    const pool = useObjectPoolStore()
    // The mocked workspace store reports currentWorkspaceId 'ws-1'
    pool.importObjects([makeEvent({ id: 'evt-current' })], {
      scope: Scope.workspace('ws-1'),
    })

    sendSync({
      syncType: 'full',
      syncedAt: '2026-07-12T10:00:00.000Z',
      workspaceId: 'ws-2',
      objects: [makeEvent({ id: 'evt-other' })],
    })

    // ws-1's data survives; the sync landed in ws-2's scope
    expect(pool.get('event', 'evt-current')).toBeDefined()
    expect(pool.scopesOf('evt-current')).toEqual([Scope.workspace('ws-1')])
    expect(pool.scopesOf('evt-other')).toEqual([Scope.workspace('ws-2')])
  })

  it('stamps the sync cursor for the workspace on the payload', () => {
    sendSync({
      syncType: 'full',
      syncedAt: '2026-07-12T10:00:00.000Z',
      workspaceId: 'ws-2',
      objects: [],
    })

    expect(store.getSyncedAt('ws-2')).toBe('2026-07-12T10:00:00.000Z')
    expect(store.getSyncedAt('ws-1')).toBeUndefined()
  })

  it('falls back to the current workspace when the payload has no workspaceId', () => {
    const pool = useObjectPoolStore()

    sendSync({
      syncType: 'full',
      syncedAt: '2026-07-12T10:00:00.000Z',
      objects: [makeEvent({ id: 'evt-legacy' })],
    })

    expect(pool.scopesOf('evt-legacy')).toEqual([Scope.workspace('ws-1')])
    expect(store.getSyncedAt('ws-1')).toBe('2026-07-12T10:00:00.000Z')
  })

  // hasSynced gates the loading screen, cache-hydration aborts, and the
  // restore of persisted pending overlays. The tiny personal sync arriving
  // first must not flip it — that aborted workspace hydration mid-way.
  it('does not flip hasSynced on a personal sync, only on a workspace sync', () => {
    sendSync({
      syncType: 'personal',
      syncedAt: '2026-07-12T10:00:00.000Z',
      objects: [],
    })
    expect(store.hasSynced).toBe(false)

    sendSync({
      syncType: 'full',
      syncedAt: '2026-07-12T10:00:00.000Z',
      workspaceId: 'ws-1',
      objects: [],
    })
    expect(store.hasSynced).toBe(true)
  })

  it('flips hasSynced on authentication when the user has no workspaces', () => {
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
    setActivePinia(createPinia())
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

  it('pulls its own scope and the current workspace once authenticated', async () => {
    await store.connect()
    authenticate()

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'user:u1', cursor: null, firstLoad: true },
      { type: 'pull', scope: 'workspace:ws-1', cursor: null, firstLoad: true },
    ])
  })

  it('pulls from the cursor restored from the cache', async () => {
    store.restoreCursor('workspace:ws-1', 'cached-cursor')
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
    store.restoreCursor('workspace:ws-1', 'cached-cursor')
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

    store.sendSwitchWorkspace('ws-2')

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'workspace:ws-2', cursor: null, firstLoad: true },
    ])
  })

  // Followed, every change there would still cost the server a pull
  it('stops following the workspace it leaves', async () => {
    await store.connect()
    authenticate()

    store.sendSwitchWorkspace('ws-2')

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

  it('[SYNC-G-403] reports what each applied message confirmed', async () => {
    const { onSyncApplied } = await import('@/api/syncEvents')
    const seen: unknown[] = []
    const stop = onSyncApplied((event) => seen.push(event))
    await store.connect()
    authenticate()

    receive(syncMessage({ reset: false, from: null, confirmedMutations: [4] }))
    stop()

    expect(seen).toEqual([
      { scope: 'workspace:ws-1', confirmedMutations: [4], reset: false },
    ])
  })

  it('[SYNC-G-1004] remembers who changed each object', async () => {
    await store.connect()
    authenticate()

    receive(syncMessage({ changedBy: { 'evt-1': 'u2' } }))

    expect(store.changedBy['evt-1']).toMatchObject({ userId: 'u2' })
  })

  it('[SYNC-G-804] rebuilds every followed scope from the server on request', async () => {
    store.restoreCursor('workspace:ws-1', 'cached-cursor')
    await store.connect()
    authenticate()
    lastSocket.send.mockClear()

    store.rebuildFromServer()

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'user:u1', cursor: null, firstLoad: true },
      { type: 'pull', scope: 'workspace:ws-1', cursor: null, firstLoad: true },
    ])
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
    })
  })

  it("[SYNC-G-702] reloads a workspace when the user's own role in it changes", async () => {
    await store.connect()
    authenticate()
    receive(
      syncMessage({
        objects: [
          makeMember({ userId: 'u1', workspaceId: 'ws-1', role: 'member' }),
        ],
      })
    )
    lastSocket.send.mockClear()

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          makeMember({ userId: 'u1', workspaceId: 'ws-1', role: 'admin' }),
        ],
      })
    )

    expect(sent('pull')).toEqual([
      { type: 'pull', scope: 'workspace:ws-1', cursor: null },
    ])
  })

  // A profile edit touches the membership row too
  it('keeps the workspace when only the rest of their membership changes', async () => {
    await store.connect()
    authenticate()
    receive(
      syncMessage({
        objects: [makeMember({ userId: 'u1', workspaceId: 'ws-1' })],
      })
    )
    lastSocket.send.mockClear()

    receive(
      syncMessage({
        from: 'c1',
        to: 'c2',
        reset: false,
        objects: [
          makeMember({
            userId: 'u1',
            workspaceId: 'ws-1',
            name: 'Renamed',
            updatedAt: '2026-02-01T00:00:00.000Z',
          }),
        ],
      })
    )

    expect(sent('pull')).toEqual([])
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

    // Tab switches and a first mutation can each send a pull before the
    // first answer arrives; the second answer must arrive whole too
    it('applies both parts of a second first load', async () => {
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

  it('[SYNC-G-1102] sends its reports on the ping tick, at most once a minute', async () => {
    vi.useFakeTimers()
    await store.connect()
    authenticate()
    reporter.flushSyncReports.mockClear()

    for (let i = 0; i < 7; i++) {
      await vi.advanceTimersByTimeAsync(10_000)
      receive({ type: 'pong' })
    }

    expect(reporter.flushSyncReports).toHaveBeenCalledTimes(1)
  })

  it('knows which scopes it follows', async () => {
    await store.connect()
    authenticate()

    expect(store.follows('workspace:ws-1')).toBe(true)
    expect(store.follows('user:u1')).toBe(true)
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
    setActivePinia(createPinia())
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

// ---- connectionFailed tests ------------------------------------------------

describe('useWebSocketStore — connectionFailed', () => {
  beforeEach(() => {
    installWebSocketMock()
    setActivePinia(createPinia())
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('sets connectionFailed when ticket fetch throws a network error', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    expect(store.connectionFailed).toBe(false)
    await store.connect()
    expect(store.connectionFailed).toBe(true)
  })

  it('sets connectionFailed when ticket fetch is aborted (timeout)', async () => {
    const { rawApi } = await import('@/api/client')
    const abortError = new DOMException(
      'The operation was aborted.',
      'AbortError'
    )
    vi.mocked(rawApi.post).mockRejectedValueOnce(abortError)

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    expect(store.connectionFailed).toBe(false)
    await store.connect()
    expect(store.connectionFailed).toBe(true)
  })

  it('does not set connectionFailed on a 401 (session expired)', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce({
      status: 401,
      message: 'Unauthorized',
    })

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.connectionFailed).toBe(false)
  })

  it('does not set connectionFailed on a successful connection', async () => {
    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.connectionFailed).toBe(false)
  })

  it('resets connectionFailed on disconnect', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.connectionFailed).toBe(true)

    store.disconnect()
    expect(store.connectionFailed).toBe(false)
  })

  it('resets connectionFailed when a subsequent connect succeeds', async () => {
    const { rawApi } = await import('@/api/client')
    vi.mocked(rawApi.post).mockRejectedValueOnce(new Error('Network error'))

    const { useWebSocketStore } = await import('./websocket')
    const store = useWebSocketStore()

    await store.connect()
    expect(store.connectionFailed).toBe(true)

    // state is 'disconnected' after the failed attempt, so connect() can run again
    await store.connect()
    expect(store.connectionFailed).toBe(false)
  })
})

// ---- gitSha update-trigger tests -------------------------------------------

describe('useWebSocketStore — gitSha triggers SW update on version change', () => {
  beforeEach(() => {
    installWebSocketMock()
    setActivePinia(createPinia())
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
    setActivePinia(createPinia())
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
    setActivePinia(createPinia())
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
})
