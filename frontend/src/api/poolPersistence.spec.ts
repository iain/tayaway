import { Scope } from '@/api/scope'
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { poolPersistence } from './poolPersistence'
import * as poolDb from '@/api/poolDb'
import {
  offPoolChange,
  onPoolChange,
  useObjectPoolStore,
  type PoolChange,
} from '@/stores/objectPool'
import { countSessionEnd } from '@/api/signIns'
import { STORAGE_NAMES } from '@/api/storageNames'
import { useWebSocketStore } from '@/stores/websocket'
import type { PoolObject } from '@/types/pool'

// Minimal requestIdleCallback polyfill for JSDOM (which does not implement it).
// Must be installed after vi.useFakeTimers() since fake timers may clobber globals.
// The callbacks map is re-created each beforeEach to ensure clean state.
let idleCallbacks: Map<number, IdleRequestCallback> = new Map()
let idleHandle = 0

function installIdlePolyfill(): void {
  idleHandle = 0
  idleCallbacks = new Map()
  globalThis.requestIdleCallback = (cb: IdleRequestCallback): number => {
    const handle = ++idleHandle
    idleCallbacks.set(handle, cb)
    return handle
  }
  globalThis.cancelIdleCallback = (handle: number): void => {
    idleCallbacks.delete(handle)
  }
}

function flushIdleCallbacks(): void {
  for (const [handle, cb] of idleCallbacks) {
    idleCallbacks.delete(handle)
    cb({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline)
  }
}

vi.mock('@/api/poolDb', () => ({
  writeObjects: vi.fn().mockResolvedValue([]),
  replaceScope: vi.fn().mockResolvedValue(undefined),
  clearScope: vi.fn().mockResolvedValue(undefined),
  storedCopy: vi.fn(async () => undefined),
  claimCopy: vi.fn(async () => {}),
  loadMeta: vi.fn().mockResolvedValue({
    syncedAt: new Map(),
    copies: new Map(),
    cursors: new Map(),
  }),
  timesCacheClosed: () => 0,
  cacheTried: vi.fn(async () => {}),
  loadObjectsByType: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/stores/objectPool', () => ({
  useObjectPoolStore: vi.fn(() => ({
    importObjects: vi.fn(),
    hide: vi.fn(),
    getServer: vi.fn(() => undefined),
  })),
  onPoolChange: vi.fn(),
  offPoolChange: vi.fn(),
}))

vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: vi.fn(() => ({
    hasSynced: false,
    appShown: false,
    getSyncedAt: vi.fn(() => undefined),
    getCursor: vi.fn(() => undefined),
    restoreScope: vi.fn(),
    hasArrived: vi.fn(() => false),
  })),
}))

const selection = vi.hoisted(() => ({
  current: 'ws-1' as string | null,
  linked: null as string | null,
  toRestore: 'ws-1' as string | null,
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: vi.fn(() => ({
    get currentWorkspaceId() {
      return selection.current
    },
    linkedWorkspaceId: selection.linked,
    workspaceToRestore: () => selection.toRestore,
  })),
}))

const shown = vi.hoisted(() => ({ userId: 'user-1' as string | null }))
vi.mock('@/stores/auth', () => ({
  useAuthStore: vi.fn(() => ({ currentUserId: shown.userId })),
}))

beforeEach(() => {
  localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-1')
})

// Flushes that wrote something; an empty buffer still makes an empty call
function objectWrites(): unknown[][] {
  return vi
    .mocked(poolDb.writeObjects)
    .mock.calls.map(([writes]) => writes)
    .filter((writes) => writes.length > 0)
}

// Dispatch a real visibilitychange event after setting visibilityState so the
// handler can read document.visibilityState correctly
function triggerVisibilityChange(state: 'hidden' | 'visible'): void {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('poolPersistence — visibilitychange flush', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    // Install the polyfill after useFakeTimers() so it isn't overridden
    installIdlePolyfill()
    vi.mocked(poolDb.writeObjects).mockReset().mockResolvedValue([])
    vi.mocked(onPoolChange).mockReset()

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    })
  })

  afterEach(() => {
    // Reset module-level state so subsequent tests start clean
    poolPersistence.stopPersisting()
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    })
  })

  it('registers a visibilitychange listener on startPersisting', () => {
    const addSpy = vi.spyOn(document, 'addEventListener')
    const { startPersisting } = poolPersistence
    startPersisting()
    expect(addSpy).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function)
    )
    addSpy.mockRestore()
  })

  it('removes the visibilitychange listener on stopPersisting', () => {
    const { startPersisting, stopPersisting } = poolPersistence
    startPersisting()
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    stopPersisting()
    expect(removeSpy).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function)
    )
    removeSpy.mockRestore()
  })

  it('flushes pending saves immediately when page becomes hidden', async () => {
    // Capture the pool change handler so we can simulate incoming pool changes
    let capturedPoolChangeHandler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((handler) => {
      capturedPoolChangeHandler = handler
    })

    const { startPersisting } = poolPersistence
    startPersisting()

    expect(capturedPoolChangeHandler).not.toBeNull()

    // Simulate a pool 'set' change — this schedules a 500ms debounce
    capturedPoolChangeHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: {
        id: 'evt-1',
        objectType: 'event',
        workspaceId: 'ws-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    })

    // The debounce timer is now active — saveObjects has NOT been called yet
    expect(poolDb.writeObjects).not.toHaveBeenCalled()

    // Simulate the page becoming hidden before the 500ms timer fires
    triggerVisibilityChange('hidden')

    // flushWrites is async — let pending microtasks settle
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalledTimes(1)
    expect(poolDb.writeObjects).toHaveBeenCalledWith(
      [
        {
          kind: 'put',
          scope: Scope.workspace('ws-1'),
          object: expect.objectContaining({ id: 'evt-1', objectType: 'event' }),
        },
      ],
      expect.anything()
    )

    // Advancing the full timer should not trigger a second write
    await vi.advanceTimersByTimeAsync(500)
    expect(poolDb.writeObjects).toHaveBeenCalledTimes(1)
  })

  it('does not flush when page becomes visible', async () => {
    let capturedPoolChangeHandler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((handler) => {
      capturedPoolChangeHandler = handler
    })

    const { startPersisting } = poolPersistence
    startPersisting()

    capturedPoolChangeHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: {
        id: 'evt-2',
        objectType: 'event',
        workspaceId: 'ws-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    })

    // visibilityState remains 'visible' — handler should not flush
    triggerVisibilityChange('visible')

    await Promise.resolve()
    await Promise.resolve()

    // Debounce still pending — no write yet
    expect(poolDb.writeObjects).not.toHaveBeenCalled()
  })

  it('defers writes via requestIdleCallback after the 500ms debounce', async () => {
    let capturedPoolChangeHandler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((handler) => {
      capturedPoolChangeHandler = handler
    })

    const { startPersisting } = poolPersistence
    startPersisting()

    capturedPoolChangeHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: {
        id: 'evt-3',
        objectType: 'event',
        workspaceId: 'ws-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    })

    // After the 500ms debounce fires, the write is pending as an idle callback —
    // not yet executed.
    await vi.advanceTimersByTimeAsync(500)
    expect(poolDb.writeObjects).not.toHaveBeenCalled()
    expect(idleCallbacks.size).toBe(1)

    // Once the browser becomes idle, the write executes.
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalledTimes(1)
    expect(poolDb.writeObjects).toHaveBeenCalledWith(
      [
        {
          kind: 'put',
          scope: Scope.workspace('ws-1'),
          object: expect.objectContaining({ id: 'evt-3', objectType: 'event' }),
        },
      ],
      expect.anything()
    )
  })

  it('flushes immediately when page becomes hidden while idle callback is pending', async () => {
    let capturedPoolChangeHandler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((handler) => {
      capturedPoolChangeHandler = handler
    })

    const { startPersisting } = poolPersistence
    startPersisting()

    capturedPoolChangeHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: {
        id: 'evt-4',
        objectType: 'event',
        workspaceId: 'ws-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    })

    // Advance past debounce — idle callback is now registered but not yet run
    await vi.advanceTimersByTimeAsync(500)
    expect(idleCallbacks.size).toBe(1)
    expect(poolDb.writeObjects).not.toHaveBeenCalled()

    triggerVisibilityChange('hidden')
    await Promise.resolve()
    await Promise.resolve()
    expect(objectWrites()).toHaveLength(1)

    // The idle callback still due finds nothing left to write
    flushIdleCallbacks()
    await Promise.resolve()
    expect(objectWrites()).toHaveLength(1)
  })

  it('writes nothing buffered once stopped, even when the idle callback runs', async () => {
    let capturedPoolChangeHandler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((handler) => {
      capturedPoolChangeHandler = handler
    })

    const { startPersisting, stopPersisting } = poolPersistence
    startPersisting()

    capturedPoolChangeHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: {
        id: 'evt-5',
        objectType: 'event',
        workspaceId: 'ws-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    })

    await vi.advanceTimersByTimeAsync(500)
    expect(idleCallbacks.size).toBe(1)

    stopPersisting()
    flushIdleCallbacks()
    await Promise.resolve()

    expect(objectWrites()).toEqual([])
  })
})

describe('poolPersistence — multi-workspace scope routing', () => {
  let capturedHandler: ((change: PoolChange) => void) | null = null

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    installIdlePolyfill()
    capturedHandler = null
    vi.mocked(onPoolChange)
      .mockReset()
      .mockImplementation((h) => {
        capturedHandler = h
      })
    vi.mocked(poolDb.writeObjects).mockReset().mockResolvedValue([])
    vi.mocked(poolDb.replaceScope).mockReset().mockResolvedValue(undefined)
    // Pin a stable websocket store instance so per-test overrides in this
    // describe can't leak into each other
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      appShown: false,
      getSyncedAt: vi.fn(() => undefined),
      getCursor: vi.fn(() => undefined),
    } as unknown as ReturnType<typeof useWebSocketStore>)
    poolPersistence.startPersisting()
  })

  afterEach(() => {
    poolPersistence.stopPersisting()
    vi.useRealTimers()
  })

  it('writes each object to the scope its change event carries', async () => {
    // Events declare their scope explicitly; the persistence layer just
    // routes by that tag and doesn't re-classify anything.
    capturedHandler!({
      type: 'set',
      scope: Scope.personal(),
      object: {
        id: 'note-1',
        objectType: 'notification',
        userId: 'user-1',
        workspaceId: 'ws-2',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as unknown as PoolObject,
    })
    capturedHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: {
        id: 'evt-A',
        objectType: 'event',
        workspaceId: 'ws-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    })

    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalledWith(
      [
        {
          kind: 'put',
          scope: Scope.personal(),
          object: expect.objectContaining({ id: 'note-1' }),
        },
        {
          kind: 'put',
          scope: Scope.workspace('ws-1'),
          object: expect.objectContaining({ id: 'evt-A' }),
        },
      ],
      expect.anything()
    )
  })

  // The persisted cursor must never run ahead of the persisted objects:
  // cold starts trust it for partial syncs, and a crash between an eager
  // cursor write and the debounced object flush would leave a cache that
  // claims sync N while missing sync N's objects.
  it('[SYNC-G-316] persists the sync cursor with the object flush, not before it', async () => {
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      appShown: false,
      getSyncedAt: vi.fn(() => '2026-07-12T10:00:00.000Z'),
      getCursor: vi.fn(() => undefined),
    } as unknown as ReturnType<typeof useWebSocketStore>)

    capturedHandler!({
      type: 'import',
      fromCache: false,
      scope: Scope.workspace('ws-1'),
      objects: [
        {
          id: 'evt-A',
          objectType: 'event',
          workspaceId: 'ws-1',
          updatedAt: '2026-01-01T00:00:00.000Z',
        } as PoolObject,
      ],
    })

    expect(poolDb.writeObjects).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalledWith(
      [expect.objectContaining({ kind: 'put' })],
      [
        {
          scope: Scope.workspace('ws-1'),
          syncedAt: '2026-07-12T10:00:00.000Z',
          cursor: undefined,
        },
      ]
    )
  })

  it('[SYNC-G-316] persists the pull cursor with the object flush, not before it', async () => {
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      appShown: false,
      getSyncedAt: vi.fn(() => undefined),
      getCursor: vi.fn(() => 'cursor-7'),
    } as unknown as ReturnType<typeof useWebSocketStore>)

    capturedHandler!({
      type: 'import',
      fromCache: false,
      scope: Scope.personal(),
      objects: [
        {
          id: 'n-1',
          objectType: 'notification',
          updatedAt: '2026-01-01T00:00:00.000Z',
        } as PoolObject,
      ],
    })
    expect(poolDb.writeObjects).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalledWith(
      [expect.objectContaining({ kind: 'put' })],
      [
        {
          scope: Scope.personal(),
          syncedAt: undefined,
          cursor: 'cursor-7',
        },
      ]
    )
  })

  // A message applied while the writes run moves the cursor, but its
  // objects wait for the next flush
  it('[SYNC-G-316] [SYNC-G-320] persists the cursor the flushed objects came with', async () => {
    let cursor = 'cursor-7'
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      appShown: false,
      getSyncedAt: vi.fn(() => undefined),
      getCursor: vi.fn(() => cursor),
    } as unknown as ReturnType<typeof useWebSocketStore>)
    vi.mocked(poolDb.writeObjects).mockImplementationOnce(async () => {
      cursor = 'cursor-8'
      return []
    })

    capturedHandler!({
      type: 'import',
      fromCache: false,
      scope: Scope.personal(),
      objects: [
        {
          id: 'n-1',
          objectType: 'notification',
          updatedAt: '2026-01-01T00:00:00.000Z',
        } as PoolObject,
      ],
    })
    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenLastCalledWith(
      [expect.objectContaining({ kind: 'put' })],
      [
        {
          scope: Scope.personal(),
          syncedAt: undefined,
          cursor: 'cursor-7',
        },
      ]
    )
  })

  // A broadcast merged during a chunked replace is dropped from the write
  // buffer (it would race the authoritative replace), but the pool keeps
  // the newer copy — the cache must converge to the pool afterwards.
  it('re-buffers newer copies dropped by a replace so IDB converges to the pool', async () => {
    const newer = {
      id: 'evt-A',
      objectType: 'event',
      updatedAt: '2026-01-02T00:00:00.000Z',
    } as PoolObject
    vi.mocked(useObjectPoolStore).mockReturnValue({
      importObjects: vi.fn(),
      hide: vi.fn(),
      getServer: vi.fn(() => newer),
    } as unknown as ReturnType<typeof useObjectPoolStore>)

    capturedHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: newer,
    })
    capturedHandler!({
      type: 'replaceScope',
      scope: Scope.workspace('ws-1'),
      objects: [
        {
          id: 'evt-A',
          objectType: 'event',
          updatedAt: '2026-01-01T00:00:00.000Z',
        } as PoolObject,
      ],
    })
    await Promise.resolve()
    await Promise.resolve()

    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalledWith(
      [
        {
          kind: 'put',
          scope: Scope.workspace('ws-1'),
          object: expect.objectContaining({
            id: 'evt-A',
            updatedAt: '2026-01-02T00:00:00.000Z',
          }),
        },
      ],
      expect.anything()
    )
  })

  it('replaces only the active workspace scope on a full sync — other workspaces survive', async () => {
    capturedHandler!({
      type: 'replaceScope',
      scope: Scope.workspace('ws-1'),
      objects: [
        {
          id: 'evt-A',
          objectType: 'event',
          workspaceId: 'ws-1',
          updatedAt: '2026-01-01T00:00:00.000Z',
        } as PoolObject,
      ],
    })

    await vi.advanceTimersByTimeAsync(0)

    expect(poolDb.replaceScope).toHaveBeenCalledWith(
      Scope.workspace('ws-1'),
      expect.arrayContaining([expect.objectContaining({ id: 'evt-A' })]),
      undefined,
      undefined
    )
  })

  it('[SYNC-G-701] deletes a scope the user lost from storage, buffered writes included', async () => {
    vi.mocked(poolDb.clearScope).mockClear()
    vi.mocked(poolDb.writeObjects).mockClear()
    const lost = {
      id: 'list-1',
      objectType: 'taskList',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as PoolObject
    const kept = { ...lost, id: 'list-2' } as PoolObject
    capturedHandler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: lost,
    })
    capturedHandler!({
      type: 'set',
      scope: Scope.workspace('ws-2'),
      object: kept,
    })

    capturedHandler!({ type: 'forgetScope', scope: Scope.workspace('ws-1') })
    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await vi.advanceTimersByTimeAsync(0)

    expect(poolDb.clearScope).toHaveBeenCalledWith(Scope.workspace('ws-1'))
    const written = vi.mocked(poolDb.writeObjects).mock.calls.flat(2)
    expect(written).not.toContainEqual(
      expect.objectContaining({ object: lost })
    )
    // Another scope's buffered writes stay
    expect(written).toContainEqual(expect.objectContaining({ object: kept }))
  })

  it('keeps the cache of a scope the pool only set aside', async () => {
    vi.mocked(poolDb.clearScope).mockClear()

    capturedHandler!({ type: 'clearScope', scope: Scope.workspace('ws-1') })
    await Promise.resolve()

    expect(poolDb.clearScope).not.toHaveBeenCalled()
  })
})

describe('poolPersistence — progressive cache loading', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    installIdlePolyfill()
    localStorage.setItem('current_workspace_id', 'ws-1')

    vi.mocked(poolDb.loadMeta)
      .mockReset()
      .mockResolvedValue({
        syncedAt: new Map([
          [Scope.workspace('ws-1'), new Date().toISOString()],
        ]),
        copies: new Map(),
        cursors: new Map(),
      })
    vi.mocked(poolDb.loadObjectsByType).mockReset().mockResolvedValue([])

    leaveWorkspace.mockClear()
    vi.mocked(useObjectPoolStore).mockReturnValue({
      importObjects: vi.fn(),
      hide: vi.fn(),
    } as unknown as ReturnType<typeof useObjectPoolStore>)

    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      appShown: false,
      getSyncedAt: vi.fn(() => undefined),
      restoreScope: vi.fn(),
      leaveWorkspace,
      follows,
      hasArrived: vi.fn(() => false),
    } as unknown as ReturnType<typeof useWebSocketStore>)
  })

  afterEach(() => {
    localStorage.removeItem('current_workspace_id')
    poolPersistence.stopPersisting()
    vi.useRealTimers()
  })

  const leaveWorkspace = vi.fn()
  const follows = vi.fn(() => false)

  function selecting(chosen: Partial<typeof selection>): void {
    const before = { ...selection }
    onTestFinished(() => void Object.assign(selection, before))
    Object.assign(selection, chosen)
  }

  it('loads only the workspace of a link opened before start-up', async () => {
    selecting({ current: null, linked: 'ws-2', toRestore: 'ws-2' })

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(poolDb.loadObjectsByType).toHaveBeenCalledWith(
      Scope.workspace('ws-2'),
      'event'
    )
    expect(poolDb.loadObjectsByType).not.toHaveBeenCalledWith(
      Scope.workspace('ws-1'),
      expect.anything()
    )
  })

  it("leaves out a cached list that comes in after the server's", async () => {
    selecting({ current: null, linked: 'ws-2', toRestore: null })
    const socket = useWebSocketStore()
    vi.mocked(poolDb.loadObjectsByType).mockImplementation(async () => {
      Object.assign(socket, { hasSynced: true })
      return [{ id: 'ws-1', objectType: 'workspace' }] as never
    })

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(useObjectPoolStore().importObjects).not.toHaveBeenCalled()
  })

  it('drops what it loaded when the server chose another workspace meanwhile', async () => {
    selecting({ current: 'ws-2', toRestore: 'ws-1' })

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(leaveWorkspace).toHaveBeenCalledWith('ws-1')
  })

  it('leaves it to the socket when the server chose another workspace but this one is still theirs', async () => {
    selecting({ current: 'ws-2', toRestore: 'ws-1' })
    follows.mockReturnValueOnce(true)

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(leaveWorkspace).not.toHaveBeenCalled()
  })

  it('drops what it loaded for another workspace when reading fails too', async () => {
    selecting({ current: null, toRestore: 'ws-1' })
    vi.mocked(poolDb.loadObjectsByType).mockImplementation(async () => {
      selection.current = 'ws-2'
      throw new Error('The cache closed')
    })

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(leaveWorkspace).toHaveBeenCalledWith('ws-1')
  })

  it('reads metadata first then loads objects by type', async () => {
    const memberObj = {
      id: 'm-1',
      objectType: 'member',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as PoolObject
    const eventObj = {
      id: 'e-1',
      objectType: 'event',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as PoolObject

    vi.mocked(poolDb.loadObjectsByType).mockImplementation(
      async (scope, type) => {
        if (scope === Scope.workspace('ws-1') && type === 'member')
          return [memberObj]
        if (scope === Scope.workspace('ws-1') && type === 'event')
          return [eventObj]
        return []
      }
    )

    const pool = useObjectPoolStore()
    const { loadFromCache } = poolPersistence

    // Run all timers and microtasks to complete progressive loading
    const loadPromise = loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(leaveWorkspace).not.toHaveBeenCalled()
    const listener = vi.mocked(onPoolChange).mock.lastCall![0]
    expect(offPoolChange).toHaveBeenLastCalledWith(listener)
    expect(poolDb.loadMeta).toHaveBeenCalledTimes(1)
    expect(poolDb.loadObjectsByType).toHaveBeenCalledWith(
      Scope.personal(),
      'member'
    )
    expect(poolDb.loadObjectsByType).toHaveBeenCalledWith(
      Scope.workspace('ws-1'),
      'member'
    )
    expect(poolDb.loadObjectsByType).toHaveBeenCalledWith(
      Scope.workspace('ws-1'),
      'event'
    )
    // fromCache marks the import as hydration, not server confirmation —
    // it must not clear temp marks on queued optimistic creates
    expect(pool.importObjects).toHaveBeenCalledWith([memberObj], {
      scope: Scope.workspace('ws-1'),
      fromCache: true,
    })
    expect(pool.importObjects).toHaveBeenCalledWith([eventObj], {
      scope: Scope.workspace('ws-1'),
      fromCache: true,
    })
  })

  // A cursor that can no longer catch up is reset by the server
  // (SYNC-G-309), so an old cache is still the best thing to show while
  // the app catches up, and offline the only thing (SYNC-S-007)
  it('[SYNC-G-201] loads a workspace cached a month ago', async () => {
    const monthAgo = new Date(
      Date.now() - 1000 * 60 * 60 * 24 * 30
    ).toISOString()
    vi.mocked(poolDb.loadMeta).mockResolvedValue({
      syncedAt: new Map([[Scope.workspace('ws-1'), monthAgo]]),
      copies: new Map(),
      cursors: new Map(),
    })
    const eventObj = {
      id: 'e-1',
      objectType: 'event',
      updatedAt: monthAgo,
    } as PoolObject
    vi.mocked(poolDb.loadObjectsByType).mockImplementation(
      async (scope, type) => {
        if (scope === Scope.workspace('ws-1') && type === 'event')
          return [eventObj]
        return []
      }
    )

    const pool = useObjectPoolStore()
    const loading = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loading

    expect(poolDb.clearScope).not.toHaveBeenCalled()
    expect(pool.importObjects).toHaveBeenCalledWith([eventObj], {
      scope: Scope.workspace('ws-1'),
      fromCache: true,
    })
  })

  it('stops loading as soon as the server syncs mid-load', async () => {
    const wsStore = useWebSocketStore()

    let memberCallCount = 0
    vi.mocked(poolDb.loadObjectsByType).mockImplementation(
      async (_scope, type) => {
        if (type === 'member') {
          memberCallCount++
          // Simulate server sync arriving while loading members
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ;(wsStore as any).hasSynced = true
          return []
        }
        return []
      }
    )

    const pool = useObjectPoolStore()
    const { loadFromCache } = poolPersistence
    const loadPromise = loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    // Nothing more is read, and what was being read isn't imported
    expect(memberCallCount).toBe(1)
    expect(poolDb.loadObjectsByType).not.toHaveBeenCalledWith(
      expect.anything(),
      'event'
    )
    expect(pool.importObjects).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] imports nothing any more once the session ended', async () => {
    vi.mocked(poolDb.loadObjectsByType).mockImplementation(async () => {
      countSessionEnd()
      return [{ id: 'm-1', objectType: 'member' }] as never
    })

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(poolDb.loadObjectsByType).toHaveBeenCalledOnce()
    expect(useObjectPoolStore().importObjects).not.toHaveBeenCalled()
  })

  it('restores the pull cursors of the scopes it loaded', async () => {
    vi.mocked(poolDb.loadMeta).mockResolvedValue({
      syncedAt: new Map(),
      copies: new Map(),
      cursors: new Map([
        [Scope.personal(), 'c-user'],
        [Scope.workspace('ws-1'), 'c-ws'],
        [Scope.workspace('ws-9'), 'c-other'],
      ]),
    })
    vi.mocked(poolDb.loadObjectsByType).mockResolvedValue([
      {
        id: 'm-1',
        objectType: 'member',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    ])

    const wsStore = useWebSocketStore()
    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(vi.mocked(wsStore.restoreScope).mock.calls).toEqual([
      [{ scope: Scope.personal(), cursor: 'c-user' }],
      [{ scope: Scope.workspace('ws-1'), cursor: 'c-ws' }],
    ])
  })

  it('restores when the workspace last synced', async () => {
    const syncedAt = new Date().toISOString()
    vi.mocked(poolDb.loadMeta).mockResolvedValue({
      syncedAt: new Map([[Scope.workspace('ws-1'), syncedAt]]),
      copies: new Map(),
      cursors: new Map(),
    })
    vi.mocked(poolDb.loadObjectsByType).mockResolvedValue([
      {
        id: 'm-1',
        objectType: 'member',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as PoolObject,
    ])

    const wsStore = useWebSocketStore()
    const { loadFromCache } = poolPersistence
    const loadPromise = loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(wsStore.restoreScope).toHaveBeenCalledWith({
      scope: Scope.workspace('ws-1'),
      syncedAt,
    })
  })
})

describe("poolPersistence — once the storage is another user's", () => {
  const OWNER = STORAGE_NAMES.queueOwnerKey
  let change: (change: PoolChange) => void

  beforeEach(() => {
    vi.useFakeTimers()
    installIdlePolyfill()
    vi.clearAllMocks()
    vi.mocked(poolDb.writeObjects).mockReset().mockResolvedValue([])
    vi.mocked(poolDb.replaceScope).mockReset().mockResolvedValue(undefined)
    vi.mocked(useObjectPoolStore).mockReturnValue(
      {} as unknown as ReturnType<typeof useObjectPoolStore>
    )
    vi.mocked(useWebSocketStore).mockReturnValue({
      getSyncedAt: () => '2026-01-01T00:00:00Z',
      getCursor: () => 'c1',
    } as unknown as ReturnType<typeof useWebSocketStore>)
    vi.mocked(onPoolChange).mockImplementation((handler) => {
      change = handler
    })
    localStorage.setItem(OWNER, 'user-1') // whom the page shows
    poolPersistence.startPersisting()
  })

  afterEach(() => {
    poolPersistence.stopPersisting()
    localStorage.removeItem(OWNER)
    vi.useRealTimers()
  })

  function setItem(): void {
    change({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: { id: 'item-1', objectType: 'taskItem' } as PoolObject,
    })
  }

  async function flush(): Promise<void> {
    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await vi.advanceTimersByTimeAsync(0)
  }

  it('[SYNC-G-106] leaves the storage alone when it changed hands before the page got here', async () => {
    poolPersistence.stopPersisting()
    localStorage.setItem(OWNER, 'bob')
    poolPersistence.startPersisting()

    setItem()
    await flush()

    expect(objectWrites()).toEqual([])
  })

  // The session ended while the page still loaded its cache
  it('writes after a sign-in that follows a start without a user', async () => {
    poolPersistence.stopPersisting()
    shown.userId = null
    poolPersistence.startPersisting()
    shown.userId = 'user-1'
    poolPersistence.startPersisting()

    setItem()
    await flush()

    expect(objectWrites()).toHaveLength(1)
  })

  it('writes while the user is the same', async () => {
    setItem()
    await flush()

    expect(objectWrites()).toHaveLength(1)
    expect(poolDb.writeObjects).toHaveBeenCalledWith(expect.anything(), [
      {
        scope: Scope.workspace('ws-1'),
        syncedAt: '2026-01-01T00:00:00Z',
        cursor: 'c1',
      },
    ])
  })

  it('[SYNC-G-106] writes nothing more after another tab signs someone else in', async () => {
    setItem()
    localStorage.setItem(OWNER, 'bob')
    await flush()
    change({
      type: 'replaceScope',
      scope: Scope.workspace('ws-1'),
      objects: [],
    })
    change({ type: 'forgetScope', scope: Scope.workspace('ws-1') })
    await flush()

    expect(objectWrites()).toEqual([])
    expect(poolDb.clearScope).not.toHaveBeenCalled()
    expect(poolDb.replaceScope).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] writes nothing when another tab signs out while the cache opens', async () => {
    vi.mocked(poolDb.cacheTried).mockImplementationOnce(async () => {
      localStorage.removeItem(OWNER)
    })
    change({
      type: 'replaceScope',
      scope: Scope.workspace('ws-1'),
      objects: [],
    })
    await flush()

    expect(poolDb.replaceScope).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] writes nothing more after another tab signs out', async () => {
    setItem()
    localStorage.removeItem(OWNER)
    await flush()

    expect(objectWrites()).toEqual([])
  })
})
