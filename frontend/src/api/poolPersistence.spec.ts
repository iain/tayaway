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
import { reactive } from 'vue'
import { poolPersistence } from './poolPersistence'
import * as poolDb from '@/api/poolDb'
import {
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
  CACHE_VERSION: 11,
  writeObjects: vi.fn().mockResolvedValue(undefined),
  savePendingUpdates: vi.fn().mockResolvedValue(undefined),
  replaceScope: vi.fn().mockResolvedValue(undefined),
  clearScope: vi.fn().mockResolvedValue(undefined),
  saveSyncedAt: vi.fn().mockResolvedValue(undefined),
  saveCursor: vi.fn().mockResolvedValue(undefined),
  loadMeta: vi.fn().mockResolvedValue({
    cacheVersion: 11,
    syncedAt: new Map(),
    fullSyncedAt: new Map(),
    cursors: new Map(),
  }),
  loadObjectsByType: vi.fn().mockResolvedValue([]),
  loadPendingUpdatesFromDb: vi.fn().mockResolvedValue(new Map()),
  clearAll: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/stores/objectPool', () => ({
  useObjectPoolStore: vi.fn(() => ({
    pendingUpdates: new Map(),
    importObjects: vi.fn(),
    restorePendingUpdates: vi.fn(),
    getServer: vi.fn(() => undefined),
  })),
  onPoolChange: vi.fn(),
  offPoolChange: vi.fn(),
}))

vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: vi.fn(() => ({
    hasSynced: false,
    hasCachedData: false,
    restoreSyncTimestamp: vi.fn(),
    getSyncedAt: vi.fn(() => null),
    restoreFullSyncTimestamp: vi.fn(),
    getFullSyncedAt: vi.fn(() => null),
    serverScopeOf: vi.fn(() => null),
    getCursor: vi.fn(() => undefined),
    restoreCursor: vi.fn(),
  })),
}))

const selection = vi.hoisted(() => ({
  current: 'ws-1' as string | null,
  linked: null as string | null,
  toRestore: 'ws-1' as string | null,
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: vi.fn(() => ({
    currentWorkspaceId: selection.current,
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
    vi.mocked(poolDb.writeObjects).mockReset().mockResolvedValue(undefined)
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
    expect(poolDb.writeObjects).toHaveBeenCalledWith([
      {
        kind: 'put',
        scope: Scope.workspace('ws-1'),
        object: expect.objectContaining({ id: 'evt-1', objectType: 'event' }),
      },
    ])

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
    expect(poolDb.writeObjects).toHaveBeenCalledWith([
      {
        kind: 'put',
        scope: Scope.workspace('ws-1'),
        object: expect.objectContaining({ id: 'evt-3', objectType: 'event' }),
      },
    ])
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
    vi.mocked(poolDb.writeObjects).mockReset().mockResolvedValue(undefined)
    vi.mocked(poolDb.replaceScope).mockReset().mockResolvedValue(undefined)
    vi.mocked(poolDb.clearAll).mockReset().mockResolvedValue(undefined)
    // Pin a stable websocket store instance so per-test overrides in this
    // describe can't leak into each other
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      hasCachedData: false,
      restoreSyncTimestamp: vi.fn(),
      getSyncedAt: vi.fn(() => null),
      restoreFullSyncTimestamp: vi.fn(),
      getFullSyncedAt: vi.fn(() => null),
      serverScopeOf: vi.fn(() => null),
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

    expect(poolDb.writeObjects).toHaveBeenCalledWith([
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
    ])
  })

  // The persisted cursor must never run ahead of the persisted objects:
  // cold starts trust it for partial syncs, and a crash between an eager
  // cursor write and the debounced object flush would leave a cache that
  // claims sync N while missing sync N's objects.
  it('[SYNC-G-316] persists the sync cursor with the object flush, not before it', async () => {
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      hasCachedData: false,
      restoreSyncTimestamp: vi.fn(),
      getSyncedAt: vi.fn(() => '2026-07-12T10:00:00.000Z'),
      restoreFullSyncTimestamp: vi.fn(),
      getFullSyncedAt: vi.fn(() => null),
      serverScopeOf: vi.fn(() => null),
    } as unknown as ReturnType<typeof useWebSocketStore>)

    capturedHandler!({
      type: 'import',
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

    expect(poolDb.saveSyncedAt).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.writeObjects).toHaveBeenCalled()
    expect(poolDb.saveSyncedAt).toHaveBeenCalledWith(
      Scope.workspace('ws-1'),
      '2026-07-12T10:00:00.000Z'
    )
  })

  it('[SYNC-G-316] persists the pull cursor with the object flush, not before it', async () => {
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      hasCachedData: false,
      getSyncedAt: vi.fn(() => null),
      getFullSyncedAt: vi.fn(() => null),
      serverScopeOf: vi.fn(() => 'user:u1'),
      getCursor: vi.fn(() => 'cursor-7'),
    } as unknown as ReturnType<typeof useWebSocketStore>)

    capturedHandler!({
      type: 'import',
      scope: Scope.personal(),
      objects: [
        {
          id: 'n-1',
          objectType: 'notification',
          updatedAt: '2026-01-01T00:00:00.000Z',
        } as PoolObject,
      ],
    })
    expect(poolDb.saveCursor).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    flushIdleCallbacks()
    await Promise.resolve()
    await Promise.resolve()

    expect(poolDb.saveCursor).toHaveBeenCalledWith(
      Scope.personal(),
      'user:u1',
      'cursor-7'
    )
  })

  // The socket store keeps a sync time only for workspaces
  it.each([
    [
      'saveSyncedAt',
      Scope.workspace('ws-1'),
      'Failed to persist syncedAt to IndexedDB',
    ],
    [
      'saveCursor',
      Scope.personal(),
      'Failed to persist the sync cursor to IndexedDB',
    ],
  ] as const)(
    'logs a %s that fails, without throwing',
    async (save, scope, message) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const failure = new Error('quota exceeded')
      vi.mocked(poolDb[save]).mockRejectedValueOnce(failure)
      vi.mocked(useWebSocketStore).mockReturnValue({
        hasSynced: false,
        hasCachedData: false,
        getSyncedAt: vi.fn(() => '2026-07-12T10:00:00.000Z'),
        getFullSyncedAt: vi.fn(() => null),
        serverScopeOf: vi.fn(() => 'user:u1'),
        getCursor: vi.fn(() => 'cursor-7'),
      } as unknown as ReturnType<typeof useWebSocketStore>)

      capturedHandler!({
        type: 'import',
        scope,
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
      await vi.advanceTimersByTimeAsync(0)

      expect(warn).toHaveBeenCalledWith(message, failure)
      warn.mockRestore()
    }
  )

  // A message applied while the writes run moves the cursor, but its
  // objects wait for the next flush
  it('[SYNC-G-316] [SYNC-G-320] persists the cursor the flushed objects came with', async () => {
    let cursor = 'cursor-7'
    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      hasCachedData: false,
      getSyncedAt: vi.fn(() => null),
      getFullSyncedAt: vi.fn(() => null),
      serverScopeOf: vi.fn(() => 'user:u1'),
      getCursor: vi.fn(() => cursor),
    } as unknown as ReturnType<typeof useWebSocketStore>)
    vi.mocked(poolDb.writeObjects).mockImplementationOnce(async () => {
      cursor = 'cursor-8'
    })

    capturedHandler!({
      type: 'import',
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

    expect(poolDb.saveCursor).toHaveBeenLastCalledWith(
      Scope.personal(),
      'user:u1',
      'cursor-7'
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
      pendingUpdates: new Map(),
      importObjects: vi.fn(),
      restorePendingUpdates: vi.fn(),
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

    expect(poolDb.writeObjects).toHaveBeenCalledWith([
      {
        kind: 'put',
        scope: Scope.workspace('ws-1'),
        object: expect.objectContaining({
          id: 'evt-A',
          updatedAt: '2026-01-02T00:00:00.000Z',
        }),
      },
    ])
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

    await Promise.resolve()

    expect(poolDb.replaceScope).toHaveBeenCalledWith(
      Scope.workspace('ws-1'),
      expect.arrayContaining([expect.objectContaining({ id: 'evt-A' })]),
      undefined,
      undefined,
      undefined
    )
    expect(poolDb.clearAll).not.toHaveBeenCalled()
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
    await Promise.resolve()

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
        cacheVersion: 11,
        syncedAt: new Map([
          [Scope.workspace('ws-1'), new Date().toISOString()],
        ]),
        fullSyncedAt: new Map(),
        cursors: new Map(),
      })
    vi.mocked(poolDb.loadObjectsByType).mockReset().mockResolvedValue([])
    vi.mocked(poolDb.loadPendingUpdatesFromDb)
      .mockReset()
      .mockResolvedValue(new Map())
    vi.mocked(poolDb.clearAll).mockReset().mockResolvedValue(undefined)

    clearPoolScope.mockClear()
    vi.mocked(useObjectPoolStore).mockReturnValue({
      pendingUpdates: new Map(),
      importObjects: vi.fn(),
      restorePendingUpdates: vi.fn(),
      clearScope: clearPoolScope,
    } as unknown as ReturnType<typeof useObjectPoolStore>)

    vi.mocked(useWebSocketStore).mockReturnValue({
      hasSynced: false,
      hasCachedData: false,
      restoreSyncTimestamp: vi.fn(),
      getSyncedAt: vi.fn(() => null),
      restoreFullSyncTimestamp: vi.fn(),
      getFullSyncedAt: vi.fn(() => null),
      serverScopeOf: vi.fn(() => null),
      restoreCursor: vi.fn(),
    } as unknown as ReturnType<typeof useWebSocketStore>)
  })

  afterEach(() => {
    localStorage.removeItem('current_workspace_id')
    poolPersistence.stopPersisting()
    vi.useRealTimers()
  })

  const clearPoolScope = vi.fn()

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
      socket.hasSynced = true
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

    expect(clearPoolScope).toHaveBeenCalledWith(Scope.workspace('ws-1'))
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
      cacheVersion: 11,
      syncedAt: new Map([[Scope.workspace('ws-1'), monthAgo]]),
      fullSyncedAt: new Map(),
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

  it('clears cache and returns when cacheVersion is stale', async () => {
    vi.mocked(poolDb.loadMeta).mockResolvedValue({
      cacheVersion: 1, // old version
      syncedAt: new Map(),
      fullSyncedAt: new Map(),
      cursors: new Map(),
    })

    const pool = useObjectPoolStore()
    const { loadFromCache } = poolPersistence
    await loadFromCache()

    expect(poolDb.clearAll).toHaveBeenCalledTimes(1)
    expect(pool.importObjects).not.toHaveBeenCalled()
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

  it('[SYNC-G-106] shows no unsent changes any more once the session ended', async () => {
    vi.mocked(poolDb.loadPendingUpdatesFromDb).mockImplementation(async () => {
      countSessionEnd()
      return new Map()
    })

    const loadPromise = poolPersistence.loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(useObjectPoolStore().restorePendingUpdates).not.toHaveBeenCalled()
  })

  it('loads pending updates after all objects are loaded', async () => {
    const pendingMap = new Map([
      [
        'event:e-1',
        [
          {
            id: 'p-1',
            objectType: 'event',
            objectId: 'e-1',
            changes: { name: 'New' },
          },
        ],
      ],
    ])
    vi.mocked(poolDb.loadPendingUpdatesFromDb).mockResolvedValue(
      pendingMap as unknown as Awaited<
        ReturnType<typeof poolDb.loadPendingUpdatesFromDb>
      >
    )
    vi.mocked(poolDb.loadObjectsByType).mockImplementation(
      async (scope, type) => {
        if (scope === Scope.workspace('ws-1') && type === 'member') {
          return [
            {
              id: 'm-1',
              objectType: 'member',
              updatedAt: '2026-01-01T00:00:00.000Z',
            } as PoolObject,
          ]
        }
        return []
      }
    )

    const pool = useObjectPoolStore()
    const { loadFromCache } = poolPersistence
    const loadPromise = loadFromCache()
    await vi.runAllTimersAsync()
    await loadPromise

    expect(poolDb.loadPendingUpdatesFromDb).toHaveBeenCalledTimes(1)
    expect(pool.restorePendingUpdates).toHaveBeenCalledWith(pendingMap)
  })

  // Pending overlays represent commands still in the queue — the replay's
  // rollback needs their ids restored, and the user needs to see their
  // offline changes, no matter how the object cache races the first sync.
  it('restores pending updates even when the server synced first', async () => {
    const wsStore = useWebSocketStore()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(wsStore as any).hasSynced = true
    const pendingMap = new Map([['event:e-1', []]])
    vi.mocked(poolDb.loadPendingUpdatesFromDb).mockResolvedValue(
      pendingMap as unknown as Awaited<
        ReturnType<typeof poolDb.loadPendingUpdatesFromDb>
      >
    )

    const pool = useObjectPoolStore()
    const { loadFromCache } = poolPersistence
    await loadFromCache()

    // Object loading is skipped (server data is authoritative), but the
    // overlays are restored regardless
    expect(poolDb.loadObjectsByType).not.toHaveBeenCalled()
    expect(pool.restorePendingUpdates).toHaveBeenCalledWith(pendingMap)
  })

  it('restores the pull cursors of the scopes it loaded', async () => {
    vi.mocked(poolDb.loadMeta).mockResolvedValue({
      cacheVersion: 11,
      syncedAt: new Map(),
      fullSyncedAt: new Map(),
      cursors: new Map([
        [Scope.personal(), { serverScope: 'user:u1', cursor: 'c-user' }],
        [
          Scope.workspace('ws-1'),
          { serverScope: 'workspace:ws-1', cursor: 'c-ws' },
        ],
        [
          Scope.workspace('ws-9'),
          { serverScope: 'workspace:ws-9', cursor: 'c-other' },
        ],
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

    expect(wsStore.restoreCursor).toHaveBeenCalledWith('user:u1', 'c-user')
    expect(wsStore.restoreCursor).toHaveBeenCalledWith('workspace:ws-1', 'c-ws')
    expect(wsStore.restoreCursor).not.toHaveBeenCalledWith(
      'workspace:ws-9',
      'c-other'
    )
  })

  // The reconnect cursor is only trusted when the last full sync is known —
  // without restoring it, every cold start degrades to a full sync.
  it('restores the full-sync timestamp alongside the cursor', async () => {
    const syncedAt = new Date().toISOString()
    const fullSyncedAt = new Date(Date.now() - 60_000).toISOString()
    vi.mocked(poolDb.loadMeta).mockResolvedValue({
      cacheVersion: 11,
      syncedAt: new Map([[Scope.workspace('ws-1'), syncedAt]]),
      fullSyncedAt: new Map([[Scope.workspace('ws-1'), fullSyncedAt]]),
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

    expect(wsStore.restoreSyncTimestamp).toHaveBeenCalledWith('ws-1', syncedAt)
    expect(wsStore.restoreFullSyncTimestamp).toHaveBeenCalledWith(
      'ws-1',
      fullSyncedAt
    )
  })
})

describe('poolPersistence — pending overlays', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installIdlePolyfill()
    vi.mocked(poolDb.savePendingUpdates)
      .mockReset()
      .mockResolvedValue(undefined)
    vi.mocked(onPoolChange).mockReset()
  })

  afterEach(() => {
    poolPersistence.stopPersisting()
    vi.useRealTimers()
  })

  it('logs overlays it fails to save, without throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failure = new Error('quota exceeded')
    vi.mocked(poolDb.savePendingUpdates).mockRejectedValueOnce(failure)
    vi.mocked(useObjectPoolStore).mockReturnValue({
      pendingUpdates: new Map(),
    } as unknown as ReturnType<typeof useObjectPoolStore>)
    let handler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((h) => {
      handler = h
    })
    poolPersistence.startPersisting()

    handler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: { id: 'item-1', objectType: 'taskItem' } as PoolObject,
    })
    await vi.advanceTimersByTimeAsync(500)

    expect(warn).toHaveBeenCalledWith(
      'Failed to persist pending updates to IndexedDB',
      failure
    )
    warn.mockRestore()
  })

  // The store hands out a reactive Map whose values are Vue proxies, and
  // IndexedDB refuses to clone a proxy
  it('saves overlays IndexedDB can clone', async () => {
    const pendingUpdates = reactive(
      new Map([
        [
          'taskItem:item-1',
          [
            {
              id: 'p-1',
              objectType: 'taskItem',
              objectId: 'item-1',
              changes: { content: 'Milk' },
            },
          ],
        ],
      ])
    )
    vi.mocked(useObjectPoolStore).mockReturnValue({
      pendingUpdates,
    } as unknown as ReturnType<typeof useObjectPoolStore>)
    let handler: ((change: PoolChange) => void) | null = null
    vi.mocked(onPoolChange).mockImplementation((h) => {
      handler = h
    })
    poolPersistence.startPersisting()

    handler!({
      type: 'set',
      scope: Scope.workspace('ws-1'),
      object: { id: 'item-1', objectType: 'taskItem' } as PoolObject,
    })
    await vi.advanceTimersByTimeAsync(500)

    const saved = vi.mocked(poolDb.savePendingUpdates).mock.calls[0]![0]
    expect(() => structuredClone(saved)).not.toThrow()
    expect(structuredClone(saved).get('taskItem:item-1')![0]!.changes).toEqual({
      content: 'Milk',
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
    vi.mocked(poolDb.writeObjects).mockReset().mockResolvedValue(undefined)
    vi.mocked(poolDb.savePendingUpdates).mockReset().mockResolvedValue()
    vi.mocked(poolDb.replaceScope).mockReset().mockResolvedValue(undefined)
    vi.mocked(useObjectPoolStore).mockReturnValue({
      pendingUpdates: new Map(),
    } as unknown as ReturnType<typeof useObjectPoolStore>)
    vi.mocked(useWebSocketStore).mockReturnValue({
      getSyncedAt: () => '2026-01-01T00:00:00Z',
      getFullSyncedAt: () => null,
      serverScopeOf: () => 'workspace:ws-1',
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
    expect(poolDb.savePendingUpdates).toHaveBeenCalledOnce()
    expect(poolDb.saveCursor).toHaveBeenCalledOnce()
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

    expect(objectWrites()).toEqual([])
    expect(poolDb.clearScope).not.toHaveBeenCalled()
    expect(poolDb.savePendingUpdates).not.toHaveBeenCalled()
    expect(poolDb.replaceScope).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] writes nothing more after another tab signs out', async () => {
    setItem()
    localStorage.removeItem(OWNER)
    await flush()

    expect(objectWrites()).toEqual([])
    expect(poolDb.savePendingUpdates).not.toHaveBeenCalled()
  })

  // A cursor without its objects would skip them at the next start
  it('stores no cursor when the storage changes hands during the write', async () => {
    vi.mocked(poolDb.writeObjects).mockImplementationOnce(async () => {
      localStorage.setItem(OWNER, 'bob')
    })
    setItem()
    await flush()

    expect(poolDb.writeObjects).toHaveBeenCalled()
    expect(poolDb.saveCursor).not.toHaveBeenCalled()
    expect(poolDb.saveSyncedAt).not.toHaveBeenCalled()
  })
})
