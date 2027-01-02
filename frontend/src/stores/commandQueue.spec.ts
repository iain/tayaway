import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, watch } from 'vue'
import {
  useCommandQueueStore,
  CommandQueuedError,
  labelForRefs,
  reasonOf,
  replayFailureMessage,
  OLDER_VERSION_REASON,
} from './commandQueue'
import { useObjectPoolStore } from './objectPool'
import { Scope } from '@/api/scope'
import { countSessionEnd, EarlierSessionError } from '@/api/signIns'
import { emitSyncApplied } from '@/api/syncEvents'
import {
  setTabCoordinatorForTests,
  type TabCoordinator,
  type TabMessage,
} from '@/api/tabCoordinator'
import {
  makeDatePoll,
  makeEvent,
  makeTaskItem,
  okResponse,
} from '@/test/factories'
import type { ApiResponse } from '@/api/client'
import type { OptimisticRef, StoredCommand } from '@/api/commandDb'
import type { PoolEvent } from '@/types/pool'
import * as activeScope from '@/api/activeScope'
import { createRef, showChange } from './optimisticChanges'

// Mock commandDb
vi.mock('@/api/commandDb', () => {
  let commandStore: Map<string, unknown> = new Map()
  let nextId = 0
  let mutationCounter = 0

  return {
    addCommand: vi.fn(async () => {
      const id = `cmd-${nextId++}`
      commandStore.set(id, {})
      return id
    }),
    removeCommand: vi.fn(async (id: string) => {
      commandStore.delete(id)
    }),
    getPendingCommands: vi.fn(async () => []),
    getPendingCommandsIn: vi.fn(async () => []),
    getCommand: vi.fn(async () => undefined),
    setNotBefore: vi.fn(async () => {}),
    setServerErrors: vi.fn(async () => {}),
    currentClientId: vi.fn(async () => undefined),
    ensureClientId: vi.fn(async () => 'client-1'),
    addRejection: vi.fn(async () => {}),
    removeRejection: vi.fn(async () => {}),
    getRejections: vi.fn(async () => []),
    assignMutationId: vi.fn(async () => ({
      clientId: 'client-1',
      mutationId: ++mutationCounter,
    })),
    count: vi.fn(async () => 0),
    clearAll: vi.fn(async () => {
      commandStore.clear()
    }),
    // Test helper to reset state between tests
    _reset: () => {
      commandStore = new Map()
      nextId = 0
    },
  }
})

const reporter = vi.hoisted(() => ({ reportSyncEvent: vi.fn() }))
vi.mock('@/api/syncReporter', () => reporter)

// Mock api client — commandQueue uses rawApi (the pure client) directly
// and calls processPoolResponse itself on success. The mock below satisfies
// both import paths.
vi.mock('@/api/client', () => ({
  rawApi: {
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}))

// Mock processPoolResponse so commandQueue's pool-hydration call after a
// successful mutation replay doesn't need a real object pool store.
vi.mock('@/api/processPoolResponse', () => ({
  processPoolResponse: vi.fn(),
}))

// Mock notifications store — hoisted and shared so tests can assert on
// showError calls across the dynamic import in processQueue
const notificationMocks = vi.hoisted(() => ({
  showError: vi.fn(),
}))

vi.mock('./notifications', () => ({
  useNotificationsStore: () => notificationMocks,
}))

// Mock other stores used in auth error handling and the isOnline signal.
// `state` is hoisted and mutable so tests can simulate a healthy socket.
const websocketMocks = vi.hoisted(() => ({
  state: 'disconnected',
  followed: [] as string[],
  pullScope: vi.fn(),
  setClientId: vi.fn(),
}))

vi.mock('./websocket', () => ({
  useWebSocketStore: () => ({
    get state() {
      return websocketMocks.state
    },
    disconnect: vi.fn(),
    follows: (scope: string) => websocketMocks.followed.includes(scope),
    hasArrived: (scope: string) => websocketMocks.followed.includes(scope),
    dropCursor: vi.fn(),
    pullScope: websocketMocks.pullScope,
    setClientId: websocketMocks.setClientId,
  }),
}))

const shown = vi.hoisted(() => ({
  userId: null as string | null,
  checkSession: vi.fn(),
}))
vi.mock('./auth', () => ({
  useAuthStore: () => ({
    currentUserId: shown.userId,
    checkSession: shown.checkSession,
    $reset: vi.fn(),
  }),
}))

const sessionExpired = vi.hoisted(() => ({
  handleSessionExpired: vi.fn(async () => true),
}))
vi.mock('@/api/sessionExpired', () => sessionExpired)

vi.mock('@/router', () => ({
  default: {
    push: vi.fn(),
  },
}))

import { rawApi } from '@/api/client'
import { processPoolResponse } from '@/api/processPoolResponse'
import {
  addCommand,
  removeCommand,
  getPendingCommands,
  getPendingCommandsIn,
  getCommand,
  setNotBefore,
  setServerErrors,
  assignMutationId,
  currentClientId,
  ensureClientId,
  addRejection,
  removeRejection,
  getRejections,
  count as dbCount,
  clearAll,
} from '@/api/commandDb'

const mockedApi = rawApi as unknown as {
  post: ReturnType<typeof vi.fn>
  put: ReturnType<typeof vi.fn>
  patch: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
}

// As this tab shows it once its user deleted it
function deleteHere(event: PoolEvent): void {
  const pool = useObjectPoolStore()
  pool.importObjects([event], { scope: Scope.workspace('ws-1') })
  pool.hide([event])
}

// A test that ends with a retry armed would send during a later one, with
// the mocks of that one
afterEach(() => useCommandQueueStore().$reset())

describe('commandQueue store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    websocketMocks.state = 'disconnected'
  })

  describe('enqueue', () => {
    it('executes the request immediately and returns the response', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockResolvedValueOnce(okResponse({ id: 'new-1' }))

      const result = await store.enqueue('POST', '/api/events', {
        name: 'Test',
      })

      expect(result).toEqual({ data: { id: 'new-1' }, status: 200 })
      expect(mockedApi.post).toHaveBeenCalledWith(
        '/api/events',
        { name: 'Test' },
        { syncMutation: expect.objectContaining({ clientId: 'client-1' }) }
      )
    })

    it('persists the rollback linkage atomically with the command row', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockResolvedValueOnce(okResponse(null))
      const optimistic = {
        kind: 'create' as const,
        objectType: 'event' as const,
        objectId: 'evt-1',
      }

      await store.enqueue('POST', '/api/events', { name: 'X' }, optimistic)

      expect(addCommand).toHaveBeenCalledWith(
        expect.objectContaining({ optimistic })
      )
    })

    it('[SYNC-G-101] persists command to db before executing', async () => {
      const store = useCommandQueueStore()
      mockedApi.put.mockResolvedValueOnce(okResponse(null))

      await store.enqueue('PUT', '/api/events/1', { name: 'Updated' })

      expect(addCommand).toHaveBeenCalledWith({
        method: 'PUT',
        path: '/api/events/1',
        body: { name: 'Updated' },
        workspaceId: null,
        protocolVersion: expect.any(Number),
        issuerUserId: null,
      })
    })

    it('[SYNC-G-101] tells the caller once the command is stored, before sending it', async () => {
      const store = useCommandQueueStore()
      const order: string[] = []
      vi.mocked(addCommand).mockImplementationOnce(async () => {
        order.push('stored')
        return 'cmd-1'
      })
      mockedApi.put.mockImplementationOnce(async () => {
        order.push('sent')
        return okResponse(null)
      })

      await store.enqueue(
        'PUT',
        '/api/events/1',
        { name: 'Updated' },
        undefined,
        {
          onStored: () => order.push('shown'),
        }
      )

      expect(order).toEqual(['stored', 'shown', 'sent'])
    })

    it('[SYNC-G-1003] shows a stored command as queued until it is sent', async () => {
      const store = useCommandQueueStore()
      vi.mocked(addCommand).mockResolvedValueOnce('cmd-1')
      mockedApi.put.mockResolvedValueOnce(okResponse(null))
      let stateWhenStored: string | undefined

      await store.enqueue('PUT', '/api/events/1', { name: 'X' }, undefined, {
        onStored: () => (stateWhenStored = store.mutationState('cmd-1')),
      })

      expect(stateWhenStored).toBe('queued')
    })

    it('puts what the server answers into the pool, under the workspace it was issued in', async () => {
      localStorage.setItem('current_workspace_id', 'ws-A')
      const { useWorkspaceStore } = await import('./workspace')
      useWorkspaceStore().initialize(['ws-A'])
      const store = useCommandQueueStore()
      const answer = { objects: [{ id: 'evt-1', objectType: 'event' }] }
      mockedApi.post.mockResolvedValueOnce(okResponse(answer))

      await store.enqueue('POST', '/api/events', { name: 'Event' })

      const { processPoolResponse } = await import('@/api/processPoolResponse')
      expect(processPoolResponse).toHaveBeenCalledWith(
        answer,
        Scope.workspace('ws-A'),
        expect.any(Function)
      )
      localStorage.removeItem('current_workspace_id')
    })

    it('stamps the command with the protocol version that wrote it', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockResolvedValueOnce(okResponse(null))

      await store.enqueue('POST', '/api/events', { name: 'X' })

      const { PROTOCOL_VERSION } = await import('@/api/protocolVersion')
      expect(addCommand).toHaveBeenCalledWith(
        expect.objectContaining({ protocolVersion: PROTOCOL_VERSION })
      )
    })

    it('tags the enqueued command with the workspace it was issued in', async () => {
      localStorage.setItem('current_workspace_id', 'ws-A')
      const { useWorkspaceStore } = await import('./workspace')
      useWorkspaceStore().initialize(['ws-A'])
      const store = useCommandQueueStore()
      mockedApi.post.mockResolvedValueOnce(okResponse(null))

      await store.enqueue('POST', '/api/events', { name: 'Event' })

      expect(addCommand).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: 'ws-A' })
      )
      localStorage.removeItem('current_workspace_id')
    })

    it('removes command from db on success', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockResolvedValueOnce(okResponse(null))

      await store.enqueue('POST', '/api/events', {})

      expect(removeCommand).toHaveBeenCalled()
      expect(store.pendingCount).toBe(0)
    })

    it('increments then decrements pendingCount on success', async () => {
      const store = useCommandQueueStore()
      let countDuringCall: number | undefined

      mockedApi.post.mockImplementationOnce(async () => {
        countDuringCall = store.pendingCount
        return okResponse(null)
      })

      await store.enqueue('POST', '/api/events', {})

      expect(countDuringCall).toBe(1)
      expect(store.pendingCount).toBe(0)
    })

    it('throws CommandQueuedError on network failure and keeps command in db', async () => {
      const store = useCommandQueueStore()
      const networkError = new TypeError('Failed to fetch')
      Object.defineProperty(navigator, 'onLine', {
        value: false,
        configurable: true,
      })

      mockedApi.post.mockRejectedValueOnce(networkError)

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      // Command stays in db (removeCommand not called after addCommand)
      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)

      Object.defineProperty(navigator, 'onLine', {
        value: true,
        configurable: true,
      })
    })

    it('treats Safari "Load failed" TypeError as a network error', async () => {
      const store = useCommandQueueStore()
      const safariError = new TypeError('Load failed')
      Object.defineProperty(navigator, 'onLine', {
        value: true,
        configurable: true,
      })

      mockedApi.post.mockRejectedValueOnce(safariError)

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    // AbortSignal.timeout rejects fetch with a DOMException, not a
    // TypeError. The request may have reached the server, so the command
    // must stay queued — a resend carries the same mutation number, so
    // retrying is safe either way. Dropping it here silently loses the change.
    it('keeps command queued and throws CommandQueuedError on a fetch timeout', async () => {
      const store = useCommandQueueStore()
      const timeoutError = new DOMException('signal timed out', 'TimeoutError')
      mockedApi.post.mockRejectedValueOnce(timeoutError)

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    // Gateway errors are what a deploy window looks like from the client;
    // the mutation will succeed once the backend is back.
    it('keeps command queued and throws CommandQueuedError on a 503', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockRejectedValueOnce({
        status: 503,
        message: 'Service Unavailable',
      })

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    it('removes command from db and rethrows on server error', async () => {
      const store = useCommandQueueStore()
      const serverError = { status: 422, message: 'Validation failed' }
      mockedApi.post.mockRejectedValueOnce(serverError)

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toEqual(
        serverError
      )

      expect(removeCommand).toHaveBeenCalled()
      expect(store.pendingCount).toBe(0)
    })

    it('[SYNC-G-108] keeps command in db and throws CommandQueuedError on 401', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockRejectedValueOnce({ status: 401 })

      await expect(
        store.enqueue('POST', '/api/events', { name: 'Test' })
      ).rejects.toThrow(CommandQueuedError)

      // Command stays in db — preserved for replay after re-auth
      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    // Or the caller would undo a change that is still going to be sent
    it("[SYNC-G-108] says it is queued also when the ended session can't be cleared", async () => {
      vi.spyOn(console, 'error').mockImplementationOnce(() => {})
      const store = useCommandQueueStore()
      mockedApi.post.mockRejectedValueOnce({ status: 401 })
      sessionExpired.handleSessionExpired.mockRejectedValueOnce(
        new Error('No storage')
      )

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      expect(store.pendingCount).toBe(1)
    })

    it('[SYNC-G-802] keeps command in db and throws CommandQueuedError on 426', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockRejectedValueOnce({
        status: 426,
        message: 'Client update required',
      })

      await expect(
        store.enqueue('POST', '/api/events', { name: 'Test' })
      ).rejects.toThrow(CommandQueuedError)

      // Command stays in db — the forced update reloads the app and
      // initialize() re-drains it on the new version
      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    it('dispatches to the correct HTTP method', async () => {
      const store = useCommandQueueStore()

      mockedApi.delete.mockResolvedValueOnce(okResponse(null))
      await store.enqueue('DELETE', '/api/events/1')
      expect(mockedApi.delete).toHaveBeenCalledWith('/api/events/1', {
        syncMutation: expect.objectContaining({ clientId: 'client-1' }),
      })

      mockedApi.patch.mockResolvedValueOnce(okResponse(null))
      await store.enqueue('PATCH', '/api/events/1', { name: 'x' })
      expect(mockedApi.patch).toHaveBeenCalledWith(
        '/api/events/1',
        { name: 'x' },
        { syncMutation: expect.objectContaining({ clientId: 'client-1' }) }
      )
    })
  })

  describe('processQueue', () => {
    it('fetches pending commands from db and executes them', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 2

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: { name: 'A' },
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: { name: 'B' },
          createdAt: 2,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.post.mockResolvedValueOnce(okResponse(null))
      mockedApi.put.mockResolvedValueOnce(okResponse(null))

      await store.processQueue()

      expect(mockedApi.post).toHaveBeenCalledWith(
        '/api/events',
        { name: 'A' },
        expect.objectContaining({
          syncMutation: expect.objectContaining({ clientId: 'client-1' }),
        })
      )
      expect(mockedApi.put).toHaveBeenCalledWith(
        '/api/events/1',
        { name: 'B' },
        expect.objectContaining({
          syncMutation: expect.objectContaining({ clientId: 'client-1' }),
        })
      )
      expect(store.pendingCount).toBe(0)
    })

    it('[SYNC-G-104] stops processing on network error and keeps remaining commands', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 2

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 2,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)

      const networkError = new TypeError('Failed to fetch')
      Object.defineProperty(navigator, 'onLine', {
        value: false,
        configurable: true,
      })
      mockedApi.post.mockRejectedValueOnce(networkError)
      // processQueue always resyncs count from IndexedDB at the end
      vi.mocked(dbCount).mockResolvedValueOnce(2)

      await store.processQueue()

      // Second command was never attempted
      expect(mockedApi.put).not.toHaveBeenCalled()
      // pendingCount stays at 2 (neither removed)
      expect(store.pendingCount).toBe(2)

      Object.defineProperty(navigator, 'onLine', {
        value: true,
        configurable: true,
      })
    })

    it('stops processing on Safari "Load failed" TypeError and keeps commands', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 1

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      // Command is kept in DB, so resync at end of processQueue should see it
      vi.mocked(dbCount).mockResolvedValueOnce(1)

      const safariError = new TypeError('Load failed')
      Object.defineProperty(navigator, 'onLine', {
        value: true,
        configurable: true,
      })
      mockedApi.post.mockRejectedValueOnce(safariError)

      await store.processQueue()

      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    it('stops processing on a fetch timeout and keeps commands', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 1

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      vi.mocked(dbCount).mockResolvedValueOnce(1)

      mockedApi.post.mockRejectedValueOnce(
        new DOMException('signal timed out', 'TimeoutError')
      )

      await store.processQueue()

      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    it('[SYNC-G-603] removes failed server-error commands and continues with next', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 2

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 2,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)

      mockedApi.post.mockRejectedValueOnce(new Error('Server error'))
      mockedApi.put.mockResolvedValueOnce(okResponse(null))
      vi.mocked(dbCount).mockResolvedValueOnce(0)

      await store.processQueue()

      // Both commands processed and removed
      expect(mockedApi.put).toHaveBeenCalled()
      expect(store.pendingCount).toBe(0)
    })

    it('does not run concurrently — sets retryRequested instead', async () => {
      const store = useCommandQueueStore()

      let resolveFirst: () => void
      const firstBlocks = new Promise<void>((r) => {
        resolveFirst = r
      })

      vi.mocked(getPendingCommands)
        .mockImplementationOnce(async () => {
          await firstBlocks
          return []
        })
        .mockResolvedValueOnce([])

      const first = store.processQueue()
      // While first is running, calling processQueue again should not start a second run
      const second = store.processQueue()

      expect(store.isProcessing).toBe(true)

      resolveFirst!()
      await first
      await second

      // getPendingCommands called three times: the pending list refresh,
      // plus once for original, once for retry
      expect(getPendingCommands).toHaveBeenCalledTimes(3)
    })

    it('resets isProcessing when done', async () => {
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([])

      await store.processQueue()

      expect(store.isProcessing).toBe(false)
    })

    it('yields to the event loop between command executions', async () => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()
      store.pendingCount = 2

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 2,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.post.mockResolvedValueOnce(okResponse(null))
      mockedApi.put.mockResolvedValueOnce(okResponse(null))

      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')

      const processing = store.processQueue()
      await vi.runAllTimersAsync()
      await processing

      // setTimeout(r, 0) should be called once per command as the event-loop yield
      const yieldCalls = setTimeoutSpy.mock.calls.filter(
        ([, delay]) => delay === 0
      )
      expect(yieldCalls.length).toBeGreaterThanOrEqual(2)

      // Restore the spy before the fake timers: restoring it afterwards
      // would put the fake setTimeout back on globalThis.
      setTimeoutSpy.mockRestore()
      vi.useRealTimers()
    })

    it('[SYNC-G-108] handles auth errors by stopping and keeping commands', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 2

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 2,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.post.mockRejectedValueOnce({ status: 401 })
      // processQueue always resyncs count from IndexedDB at the end
      vi.mocked(dbCount).mockResolvedValueOnce(2)

      await store.processQueue()

      // Second command was never attempted; both are kept for after signing in
      expect(mockedApi.put).not.toHaveBeenCalled()
      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(2)
    })

    it('[SYNC-G-802] stops on 426 and keeps commands for replay after the forced update', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 2

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 2,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.post.mockRejectedValueOnce({ status: 426 })
      // processQueue always resyncs count from IndexedDB at the end
      vi.mocked(dbCount).mockResolvedValueOnce(2)

      await store.processQueue()

      // Second command was never attempted; nothing removed or rolled back
      expect(mockedApi.put).not.toHaveBeenCalled()
      expect(removeCommand).not.toHaveBeenCalled()
      expect(store.pendingCount).toBe(2)
      expect(notificationMocks.showError).not.toHaveBeenCalled()
    })
  })

  // A permanent server rejection during replay must undo the optimistic
  // state the command left in the pool — otherwise the UI keeps showing a
  // change the server never accepted (temp objects even survive full syncs).
  describe('optimistic rollback on permanent replay failure', () => {
    it('removes the temp object of a failed create and names it in the toast', async () => {
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      pool.set(makeEvent({ id: 'evt-1' }), {
        scope: Scope.workspace('ws-1'),
        isTemp: true,
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
          },
        },
      ])
      mockedApi.post.mockRejectedValueOnce({ status: 422, message: 'nope' })

      await store.processQueue()

      expect(pool.get('event', 'evt-1')).toBeUndefined()
      expect(removeCommand).toHaveBeenCalledWith('cmd-a')
      expect(notificationMocks.showError).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/event.*undone/)
      )
    })

    it('removes the pending overlay of a failed update', async () => {
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('ws-1'),
      })
      const pendingId = pool.addPending('event', 'evt-1', { name: 'Pending' })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'PUT' as const,
          path: '/api/events/evt-1',
          body: { name: 'Pending' },
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            pendingId,
          },
        },
      ])
      mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'nope' })

      await store.processQueue()

      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(pool.get('event', 'evt-1')?.name).toBe('Original')
    })

    it('restores the removed objects of a failed destroy', async () => {
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      deleteHere(makeEvent({ name: 'Deleted offline' }))
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'DELETE' as const,
          path: '/api/events/evt-1',
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'destroy' as const,
            removed: [
              {
                object: makeEvent({ name: 'Deleted offline' }),
                scopes: [Scope.workspace('ws-1')],
              },
            ],
          },
        },
      ])
      mockedApi.delete.mockRejectedValueOnce({ status: 422, message: 'nope' })

      await store.processQueue()

      expect(pool.get('event', 'evt-1')?.name).toBe('Deleted offline')
    })

    // Multi-object flows (add date range = temp object + pending update on
    // the poll) link an array of refs: all roll back, but it counts as ONE
    // user change in the toast.
    it('rolls back every ref of a composite linkage and counts one change', async () => {
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      pool.set(makeEvent({ id: 'evt-temp' }), {
        scope: Scope.workspace('ws-1'),
        isTemp: true,
      })
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('ws-1'),
      })
      const pendingId = pool.addPending('event', 'evt-1', { name: 'Pending' })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
          optimistic: [
            {
              kind: 'create' as const,
              objectType: 'event' as const,
              objectId: 'evt-temp',
            },
            {
              kind: 'update' as const,
              objectType: 'event' as const,
              objectId: 'evt-1',
              pendingId,
            },
          ],
        },
      ])
      mockedApi.post.mockRejectedValueOnce({ status: 422, message: 'nope' })

      await store.processQueue()

      expect(pool.get('event', 'evt-temp')).toBeUndefined()
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(notificationMocks.showError).toHaveBeenCalledExactlyOnceWith(
        "Your event change couldn't be saved and was undone."
      )
    })

    it('shows one combined toast, without claiming unlinked changes were undone', async () => {
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-b',
          method: 'POST' as const,
          path: '/api/task-lists',
          body: {},
          createdAt: 2,
          protocolVersion: 3,
        },
      ])
      mockedApi.post.mockRejectedValue({ status: 422, message: 'nope' })

      await store.processQueue()

      // Neither command carried a rollback linkage — nothing was undone,
      // so the toast must not say so.
      expect(notificationMocks.showError).toHaveBeenCalledExactlyOnceWith(
        "2 changes couldn't be saved."
      )
    })

    it('[SYNC-G-602] sends a change that depends on a refused one as itself, and reports both together', async () => {
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-list',
          method: 'POST' as const,
          path: '/api/task-lists',
          body: { id: 'list-1', name: '' },
          createdAt: 1,
          protocolVersion: 3,
        },
        {
          id: 'cmd-item',
          method: 'POST' as const,
          path: '/api/task-lists/list-1/items',
          body: { id: 'item-1', content: 'Milk' },
          createdAt: 2,
          protocolVersion: 3,
        },
      ])
      mockedApi.post
        .mockRejectedValueOnce({ status: 422, message: 'Name is required' })
        .mockRejectedValueOnce({ status: 404, message: 'Task list not found' })

      await store.processQueue()

      expect(mockedApi.post.mock.calls.map((call) => call[0])).toEqual([
        '/api/task-lists',
        '/api/task-lists/list-1/items',
      ])
      expect(removeCommand).toHaveBeenCalledWith('cmd-list')
      expect(removeCommand).toHaveBeenCalledWith('cmd-item')
      expect(notificationMocks.showError).toHaveBeenCalledExactlyOnceWith(
        "2 changes couldn't be saved."
      )
    })

    it('counts each rolled-back change when a coalesced command fails', async () => {
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('ws-1'),
      })
      const p1 = pool.addPending('event', 'evt-1', { name: 'Edit one' })
      const p2 = pool.addPending('event', 'evt-1', { name: 'Edit two' })
      const commands = [
        {
          id: 'cmd-a',
          method: 'PUT' as const,
          path: '/api/events/evt-1',
          body: { name: 'Edit one' },
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            pendingId: p1,
          },
        },
        {
          id: 'cmd-b',
          method: 'PUT' as const,
          path: '/api/events/evt-1',
          body: { name: 'Edit two' },
          createdAt: 2,
          protocolVersion: 3,
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            pendingId: p2,
          },
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'nope' })
      mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'nope' })

      await store.processQueue()

      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(notificationMocks.showError).toHaveBeenCalledExactlyOnceWith(
        "2 changes couldn't be saved and were undone."
      )
    })
  })

  // A 404 on DELETE means the object is already gone server-side (deleted
  // by another device/user, or a local-only zombie). That's the outcome the
  // delete wanted — treating it as failure restores/rolls back the removal
  // and resurrects objects the user can then never get rid of.
  describe('deleting an already-deleted object', () => {
    it('treats a 404 on a direct DELETE as success', async () => {
      const store = useCommandQueueStore()
      mockedApi.delete.mockRejectedValueOnce({
        status: 404,
        message: 'Task item not found',
      })

      await expect(
        store.enqueue('DELETE', '/api/task-items/x')
      ).resolves.toMatchObject({ status: 404 })

      expect(removeCommand).toHaveBeenCalled()
      expect(store.pendingCount).toBe(0)
    })

    it('fails an update whose object is gone', async () => {
      const notFound = { status: 404, message: 'Task item not found' }
      mockedApi.put.mockRejectedValueOnce(notFound)

      await expect(
        useCommandQueueStore().enqueue('PUT', '/api/task-items/x', {})
      ).rejects.toBe(notFound)
    })

    it('passes on a delete that failed without any answer', async () => {
      mockedApi.delete.mockRejectedValueOnce(undefined)

      await expect(
        useCommandQueueStore().enqueue('DELETE', '/api/task-items/x')
      ).rejects.toBeUndefined()
    })

    // 410: the server still records the deletion; 404: it never had it
    it.each([404, 410])(
      '[SYNC-G-303] treats a %i on a DELETE replay as success — no rollback, no toast',
      async (status) => {
        const store = useCommandQueueStore()
        const pool = useObjectPoolStore()
        vi.mocked(getPendingCommands).mockResolvedValueOnce([
          {
            id: 'cmd-a',
            method: 'DELETE' as const,
            path: '/api/task-items/x',
            createdAt: 1,
            protocolVersion: 3,
            optimistic: {
              kind: 'destroy' as const,
              removed: [
                {
                  object: makeEvent({ name: 'Already gone' }),
                  scopes: [Scope.workspace('ws-1')],
                },
              ],
            },
          },
        ])
        mockedApi.delete.mockRejectedValueOnce({
          status,
          message: 'Task item not found',
        })

        await store.processQueue()

        expect(pool.get('event', 'evt-1')).toBeUndefined()
        expect(removeCommand).toHaveBeenCalledWith('cmd-a')
        expect(notificationMocks.showError).not.toHaveBeenCalled()
      }
    )
  })

  // A queued destroy already removed the object locally — imports (a
  // reconciliation full sync re-delivering the not-yet-deleted row) must
  // not resurrect it while the delete is still waiting to replay.
  describe('pending-destroy suppression', () => {
    it('[SYNC-G-303] suppresses resurrection of a queued destroy until the replay lands', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      const removed = [
        {
          object: makeEvent({ name: 'Doomed' }),
          scopes: [Scope.workspace('ws-1')],
        },
      ]

      mockedApi.delete.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(
        store.enqueue('DELETE', '/api/events/evt-1', undefined, {
          kind: 'destroy',
          removed,
        })
      ).rejects.toThrow(CommandQueuedError)

      // A full sync re-delivers the object the server hasn't deleted yet
      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      expect(pool.get('event', 'evt-1')).toBeUndefined()

      // The armed retry replays the delete successfully
      const commandId = (await vi.mocked(addCommand).mock.results[0]!
        .value) as string
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: commandId,
          method: 'DELETE' as const,
          path: '/api/events/evt-1',
          createdAt: 1,
          protocolVersion: 3,
          optimistic: { kind: 'destroy' as const, removed },
        },
      ])
      mockedApi.delete.mockResolvedValueOnce(okResponse(null))
      await vi.runAllTimersAsync()

      // Suppression lifted — a later import (recreated object) flows again
      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      expect(pool.get('event', 'evt-1')).toBeDefined()
      vi.useRealTimers()
    })

    it('re-marks queued destroys on startup', async () => {
      const pool = useObjectPoolStore()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'DELETE' as const,
          path: '/api/events/evt-1',
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'destroy' as const,
            removed: [
              { object: makeEvent(), scopes: [Scope.workspace('ws-1')] },
            ],
          },
        },
      ])
      // The triggered replay fails retryably, keeping the command queued
      mockedApi.delete.mockRejectedValue(new TypeError('Failed to fetch'))

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    // The cache is written behind the pool, so a crash soon after a delete
    // restores the object the delete removed
    it('[SYNC-G-101] removes what a queued destroy removed when the cache restored it', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-a',
          method: 'DELETE' as const,
          path: '/api/events/evt-1',
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'destroy' as const,
            removed: [
              { object: makeEvent(), scopes: [Scope.workspace('ws-1')] },
            ],
          },
        },
      ])
      mockedApi.delete.mockRejectedValue(new TypeError('Failed to fetch'))

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })
  })

  // A live mutation must not overtake an older queued write to the same
  // resource: the direct request would reach the server first and then
  // lose to the stale replay. Conflicting mutations queue behind it and
  // ride the drain, which coalesces and sends them in order.
  describe('per-resource ordering against the queue', () => {
    it('queues a mutation when an older queued command targets the same resource', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      store.pendingCount = 1
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-old',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: { name: 'Old edit' },
          createdAt: 1,
          protocolVersion: 3,
        },
      ])

      await expect(
        store.enqueue('PUT', '/api/events/1', { name: 'New edit' })
      ).rejects.toThrow(CommandQueuedError)

      expect(mockedApi.put).not.toHaveBeenCalled()
      vi.useRealTimers()
    })
  })

  describe('in-flight direct requests', () => {
    // The command row is written before the direct request goes out, so a
    // concurrently-triggered drain could replay it — a duplicate request
    // whose double success corrupts pendingCount.
    it('[SYNC-G-102] does not replay a command whose direct request is still in flight', async () => {
      const store = useCommandQueueStore()

      let resolveDirect!: (v: ApiResponse<unknown>) => void
      mockedApi.post.mockReturnValueOnce(
        new Promise((r) => {
          resolveDirect = r
        })
      )
      const directRequest = store.enqueue('POST', '/api/events', {})
      const commandId = (await vi.mocked(addCommand).mock.results[0]!
        .value) as string

      // A drain fires while the direct request is in flight and sees its row
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: commandId,
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      // The end-of-drain resync still counts the in-flight row
      vi.mocked(dbCount).mockResolvedValueOnce(1)
      await store.processQueue()

      // Only the direct request hit the API — no duplicate replay
      expect(mockedApi.post).toHaveBeenCalledTimes(1)

      resolveDirect(okResponse(null))
      await directRequest
      expect(store.pendingCount).toBe(0)
    })
  })

  // A reset (sign-out, another user signing in) starts a new session; a
  // request the old one still had in flight must not settle into it
  describe('[SYNC-G-115] a reset while a direct request is in flight', () => {
    async function inFlightThenReset() {
      const store = useCommandQueueStore()
      let settle!: (outcome: 'ok' | 'rejected') => void
      mockedApi.post.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settle = (outcome) => {
            if (outcome === 'ok') {
              resolve(okResponse(null))
            } else {
              reject({ status: 422, message: 'Nope' })
            }
          }
        })
      )
      const old = store.enqueue('POST', '/api/events', {}).catch(() => {})
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledOnce())
      await store.reset()
      mockedApi.post.mockReturnValueOnce(new Promise(() => {}))
      void store.enqueue('POST', '/api/events', {}).catch(() => {})
      await vi.waitFor(() => expect(store.pendingCount).toBe(1))
      return { store, old, settle }
    }

    it("keeps the new session's count when the old request succeeds", async () => {
      const { store, old, settle } = await inFlightThenReset()

      settle('ok')
      await old

      expect(store.pendingCount).toBe(1)
    })

    it("[SYNC-G-106] doesn't show the new session what the old request answers", async () => {
      const { old, settle } = await inFlightThenReset()
      countSessionEnd()

      settle('ok')
      await old

      expect(processPoolResponse).not.toHaveBeenCalled()
    })

    it('[SYNC-G-106] sends nothing when the reset comes while numbering', async () => {
      const store = useCommandQueueStore()
      const numbers = { clientId: 'client-1', mutationId: 1 }
      let number!: () => void
      vi.mocked(assignMutationId).mockReturnValueOnce(
        new Promise((resolve) => (number = () => resolve(numbers)))
      )
      const change = store.enqueue('POST', '/api/events', {})
      await vi.waitFor(() => expect(assignMutationId).toHaveBeenCalledOnce())

      await store.reset()
      number()

      await expect(change).rejects.toThrow(CommandQueuedError)
      expect(mockedApi.post).not.toHaveBeenCalled()
    })

    it("stops a drain from sending the old session's other commands", async () => {
      const store = useCommandQueueStore()
      const command = (id: string) => ({
        id,
        method: 'POST' as const,
        path: '/api/events',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        command('old-1'),
        command('old-2'),
      ])
      let settle!: (v: ApiResponse<unknown>) => void
      mockedApi.post.mockReturnValueOnce(
        new Promise((resolve) => {
          settle = resolve
        })
      )
      const drain = store.processQueue()
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(1))

      await store.reset()
      settle(okResponse(null))
      await drain

      expect(mockedApi.post).toHaveBeenCalledTimes(1)
      expect(store.pendingCount).toBe(0)
    })

    it('leaves a drain of the new session running', async () => {
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'old-1',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      let settle!: (v: ApiResponse<unknown>) => void
      mockedApi.post.mockReturnValueOnce(
        new Promise((resolve) => {
          settle = resolve
        })
      )
      const oldDrain = store.processQueue()
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(1))
      await store.reset()
      mockedApi.post.mockReturnValueOnce(new Promise(() => {}))
      void store.enqueue('POST', '/api/events', {}).catch(() => {})
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(2))
      vi.mocked(getPendingCommands).mockResolvedValue([])
      void store.processQueue()

      settle(okResponse(null))
      await oldDrain

      expect(store.pendingCount).toBe(1)
    })

    function stored(id: string) {
      return {
        id,
        method: 'POST' as const,
        path: '/api/events',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      }
    }

    // The old drain is waiting on old-1's request when the reset lands
    async function drainThenReset(
      store: ReturnType<typeof useCommandQueueStore>,
      before: () => void = () => {}
    ) {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        stored('old-1'),
        stored('old-2'),
      ])
      let settle!: (outcome: 'ok' | 'rejected') => void
      mockedApi.post.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settle = (outcome) => {
            if (outcome === 'ok') {
              resolve(okResponse(null))
            } else {
              reject({ status: 422, message: 'Nope' })
            }
          }
        })
      )
      const drain = store.processQueue()
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(1))
      before()
      await store.reset()
      return { drain, settle }
    }

    it('records no rejection from an old drain', async () => {
      const store = useCommandQueueStore()
      const { drain, settle } = await drainThenReset(store)

      settle('rejected')
      await drain

      expect(store.rejections).toEqual([])
      expect(mockedApi.post).toHaveBeenCalledTimes(1)
    })

    it('stops an old drain between commands', async () => {
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        stored('old-1'),
        stored('old-2'),
      ])
      mockedApi.post.mockResolvedValueOnce(okResponse(null))
      vi.mocked(removeCommand).mockImplementationOnce(async () => {
        await store.reset()
      })

      await store.processQueue()

      expect(mockedApi.post).toHaveBeenCalledTimes(1)
    })

    it("doesn't start another round of an old drain", async () => {
      const store = useCommandQueueStore()
      const { drain, settle } = await drainThenReset(store, () => {
        void store.processQueue()
      })
      vi.mocked(getPendingCommands).mockResolvedValue([stored('new-1')])
      mockedApi.post.mockReturnValue(new Promise(() => {}))

      settle('ok')
      await drain

      expect(mockedApi.post).toHaveBeenCalledTimes(1)
      expect(store.progress).toBeNull()
    })

    it('lets the new session drain without waiting for the old request', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockReturnValueOnce(new Promise(() => {}))
      void store.enqueue('POST', '/api/events', {}).catch(() => {})
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(1))
      await store.reset()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([stored('new-1')])
      mockedApi.post.mockResolvedValueOnce(okResponse(null))

      await store.processQueue()

      expect(mockedApi.post).toHaveBeenCalledTimes(2)
    })

    it('records no rejection for the old session', async () => {
      const { store, old, settle } = await inFlightThenReset()

      settle('rejected')
      await old

      expect(store.pendingCount).toBe(1)
      expect(store.rejections).toEqual([])
    })
  })

  // A fetch blip too short to drop the WebSocket queues a command that no
  // reconnect will ever replay — the queue must retry on its own while the
  // socket stays healthy.
  describe('retry while the socket stays up', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('[SYNC-G-104] schedules a retry when a command is queued while online, and replays it', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()

      mockedApi.post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )
      expect(store.retryScheduled).toBe(true)

      // The retry replays the stored command successfully
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-0',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      mockedApi.post.mockResolvedValueOnce(okResponse(null))
      await vi.runAllTimersAsync()

      expect(removeCommand).toHaveBeenCalledWith('cmd-0')
      expect(store.retryScheduled).toBe(false)
    })

    it('keeps retrying while replays keep failing', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()

      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-0',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      vi.mocked(dbCount).mockResolvedValue(1)
      mockedApi.post.mockRejectedValue(new TypeError('Failed to fetch'))

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )
      await vi.advanceTimersByTimeAsync(120_000)

      // Initial attempt plus several retries, and another retry still armed
      expect(mockedApi.post.mock.calls.length).toBeGreaterThanOrEqual(3)
      expect(store.retryScheduled).toBe(true)
    })

    it('does not schedule a retry while the socket is down', async () => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()

      mockedApi.post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      // WS reconnect already triggers processQueue; no timer needed
      expect(store.retryScheduled).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('drops an armed retry when the socket goes down before it fires', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-0',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      vi.mocked(dbCount).mockResolvedValue(1)
      mockedApi.post.mockRejectedValue(new TypeError('Failed to fetch'))

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )
      expect(store.retryScheduled).toBe(true)

      // The pong watchdog notices the dead connection after the retry was
      // armed; the reconnect replays, so the timer must not
      websocketMocks.state = 'disconnected'
      await vi.runAllTimersAsync()

      expect(mockedApi.post).toHaveBeenCalledTimes(1)
      expect(store.retryScheduled).toBe(false)
    })

    it('does not schedule a retry after an auth error', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()

      mockedApi.post.mockRejectedValueOnce({ status: 401 })
      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      expect(store.retryScheduled).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('[SYNC-G-104] lets a drain asked for meanwhile wait as long as the server asks', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      let refuse!: (error: unknown) => void
      mockedApi.post.mockImplementationOnce(
        () => new Promise((_, reject) => (refuse = reject))
      )
      const change = store.enqueue('POST', '/api/events', {})
      await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledOnce())
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-1',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      mockedApi.post.mockResolvedValue(okResponse(null))
      await store.processQueue()

      refuse({ status: 429, retryAfterMs: 30_000 })
      await expect(change).rejects.toThrow(CommandQueuedError)

      await vi.advanceTimersByTimeAsync(29_000)
      expect(mockedApi.post).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(mockedApi.post).toHaveBeenCalledTimes(2)
    })

    it('[SYNC-G-104] retries a stored change it could not number', async () => {
      vi.useFakeTimers()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-1',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      vi.mocked(dbCount).mockResolvedValue(1)
      vi.mocked(assignMutationId).mockRejectedValueOnce(new Error('No disk'))
      mockedApi.post.mockResolvedValue(okResponse(null))

      void store.processQueue()
      await vi.advanceTimersByTimeAsync(10)
      expect(mockedApi.post).not.toHaveBeenCalled()
      expect(store.mutationState('cmd-1')).toBe('queued')

      await vi.advanceTimersByTimeAsync(5_000)
      expect(mockedApi.post).toHaveBeenCalled()
    })

    describe('with a drain asked for while a direct change fails', () => {
      async function failWith(error: unknown) {
        vi.useFakeTimers()
        websocketMocks.state = 'authenticated'
        const store = useCommandQueueStore()
        let fail!: () => void
        mockedApi.post.mockImplementationOnce(
          () => new Promise((_, reject) => (fail = () => reject(error)))
        )
        const change = store.enqueue('POST', '/api/events', {})
        await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledOnce())
        vi.mocked(getPendingCommands).mockResolvedValue([
          {
            id: 'cmd-1',
            method: 'POST' as const,
            path: '/api/events',
            body: {},
            createdAt: 1,
            protocolVersion: 3,
          },
        ])
        vi.mocked(dbCount).mockResolvedValue(1)
        await store.processQueue()
        fail()
        await expect(change).rejects.toThrow(CommandQueuedError)
      }

      // The reconnect asked for it, and nothing else asks again
      it('[SYNC-G-104] drains at once when the connection was lost', async () => {
        mockedApi.post.mockResolvedValue(okResponse(null))
        await failWith(new TypeError('Failed to fetch'))
        await vi.advanceTimersByTimeAsync(10)

        expect(mockedApi.post).toHaveBeenCalledTimes(2)
      })

      it('[SYNC-G-1108] waits out the backoff when the server is overloaded', async () => {
        mockedApi.post.mockResolvedValue(okResponse(null))
        await failWith({ status: 503 })
        await vi.advanceTimersByTimeAsync(900)
        expect(mockedApi.post).toHaveBeenCalledOnce()

        await vi.advanceTimersByTimeAsync(5_000)
        expect(mockedApi.post).toHaveBeenCalledTimes(2)
      })

      it('[SYNC-G-104] waits as long as the server asks that drain to', async () => {
        mockedApi.post.mockRejectedValue({ status: 429, retryAfterMs: 30_000 })
        await failWith(new TypeError('Failed to fetch'))
        await vi.advanceTimersByTimeAsync(29_000)
        expect(mockedApi.post).toHaveBeenCalledTimes(2)

        await vi.advanceTimersByTimeAsync(3_000)
        expect(mockedApi.post).toHaveBeenCalledTimes(3)
      })
    })

    it('[SYNC-G-104] retries when it could not read the queue', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      store.pendingCount = 1
      vi.mocked(getPendingCommands).mockRejectedValueOnce(new Error('No disk'))
      vi.mocked(dbCount).mockResolvedValueOnce(1)

      await store.processQueue()

      expect(store.retryScheduled).toBe(true)
    })

    it('[SYNC-G-104] retries when it could not count what another tab queued', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()
      vi.mocked(getPendingCommands).mockRejectedValueOnce(new Error('No disk'))
      vi.mocked(dbCount).mockRejectedValueOnce(new Error('No disk'))

      await store.processQueue()

      expect(store.retryScheduled).toBe(true)
    })

    // A refusal can be about the session before this one
    describe('after a 401 that left the user signed in', () => {
      beforeEach(() => {
        vi.useFakeTimers()
        websocketMocks.state = 'authenticated'
        sessionExpired.handleSessionExpired.mockResolvedValueOnce(false)
        mockedApi.post.mockRejectedValueOnce({ status: 401 })
      })

      it('[SYNC-G-115] retries a new change later', async () => {
        const store = useCommandQueueStore()

        await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
          CommandQueuedError
        )

        expect(store.retryScheduled).toBe(true)
      })

      it('[SYNC-G-115] retries a stored change later', async () => {
        const store = useCommandQueueStore()
        vi.mocked(getPendingCommands).mockResolvedValue([
          {
            id: 'cmd-1',
            method: 'POST' as const,
            path: '/api/events',
            body: {},
            createdAt: 1,
            protocolVersion: 3,
          },
        ])
        vi.mocked(dbCount).mockResolvedValue(1)

        void store.processQueue()
        await vi.advanceTimersByTimeAsync(10)

        expect(mockedApi.post).toHaveBeenCalledOnce()
        expect(store.retryScheduled).toBe(true)
      })
    })

    it('does not schedule a retry after a 426 — the forced update reload replays', async () => {
      vi.useFakeTimers()
      websocketMocks.state = 'authenticated'
      const store = useCommandQueueStore()

      mockedApi.post.mockRejectedValueOnce({ status: 426 })
      await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
        CommandQueuedError
      )

      expect(store.retryScheduled).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('initialize', () => {
    function storedCommand(id: string) {
      return {
        id,
        method: 'POST' as const,
        path: '/api/events',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      }
    }

    it('loads pending count from db', async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        storedCommand('a'),
        storedCommand('b'),
        storedCommand('c'),
      ])
      // processQueue (triggered by initialize) resyncs count at the end
      vi.mocked(dbCount).mockResolvedValueOnce(3)

      const store = useCommandQueueStore()
      await store.initialize()
      // initialize fires processQueue un-awaited — settle it inside this
      // test so its mock consumption can't leak into the next one
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(store.pendingCount).toBe(3)
    })

    it('[SYNC-G-101] triggers processQueue when there are pending commands', async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([storedCommand('a')])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      // Once from initialize itself, once from the triggered processQueue
      // and once for its pending list refresh
      expect(getPendingCommands).toHaveBeenCalledTimes(3)
    })

    // Versions before Sync Engine v2 numbered nothing, so the server can't
    // tell whether such a command already reached it
    it.each([
      ['protocol 2', { protocolVersion: 2 }],
      ['before protocol stamps', {}],
    ])(
      '[SYNC-G-807] reports a command queued by a version from %s instead of sending it',
      async (_label, stamp) => {
        const unstamped = {
          id: 'old',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
        }
        vi.mocked(getPendingCommands).mockResolvedValue([
          { ...unstamped, ...stamp },
        ])

        const store = useCommandQueueStore()
        await store.initialize()
        await vi.waitFor(() => expect(store.isProcessing).toBe(false))

        expect(mockedApi.post).not.toHaveBeenCalled()
        expect(removeCommand).toHaveBeenCalledWith('old')
        expect(store.pendingCount).toBe(0)
        expect(store.rejections).toEqual([
          expect.objectContaining({
            id: 'old',
            method: 'POST',
            path: '/api/events',
            reason: OLDER_VERSION_REASON,
          }),
        ])
        expect(addRejection).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'old' })
        )
      }
    )

    it.each([
      ['takes away what', 'temporary', undefined],
      ['keeps the server copy of what', 'saved', 'evt-new'],
    ])(
      '[SYNC-G-807] %s a command from an older version made',
      async (_does, copy, shown) => {
        const pool = useObjectPoolStore()
        const optimistic = createRef(makeEvent({ id: 'evt-new' }), [
          Scope.workspace('ws-1'),
        ])
        if (copy === 'temporary') {
          showChange(optimistic)
        } else {
          pool.importObjects([makeEvent({ id: 'evt-new' })], {
            scope: Scope.workspace('ws-1'),
          })
        }
        vi.mocked(getPendingCommands)
          .mockResolvedValueOnce([
            { ...storedCommand('old'), protocolVersion: 2, optimistic },
          ])
          .mockResolvedValue([])

        await useCommandQueueStore().initialize()

        expect(pool.get('event', 'evt-new')?.id).toBe(shown)
      }
    )

    // A start that crashed after storing the report but before removing
    // the command reports it again on the next start
    it('[SYNC-G-807] lists a command reported again after a crash once', async () => {
      const old = {
        id: 'old',
        method: 'POST' as const,
        path: '/api/events',
        body: {},
        createdAt: 1,
        protocolVersion: 2,
      }
      vi.mocked(getRejections).mockResolvedValueOnce([
        {
          id: 'old',
          label: null,
          reason: OLDER_VERSION_REASON,
          method: 'POST',
          path: '/api/events',
          rejectedAt: 1,
        },
      ])
      vi.mocked(getPendingCommands).mockResolvedValue([old])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(store.rejections.map((rejection) => rejection.id)).toEqual(['old'])
    })

    it('does not trigger processQueue when queue is empty', async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([])

      const store = useCommandQueueStore()
      await store.initialize()

      expect(getPendingCommands).toHaveBeenCalledTimes(1)
    })

    // Its row is from before commands carried what they made
    it("doesn't wait for a creation it can't show", async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
          },
        },
      ])

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().isTemp('evt-1')).toBe(false)
    })

    it('keeps the overlay of a queued update', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      const pendingId = pool.addPending('event', 'evt-1', { name: 'Mine' })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            pendingId,
          },
        },
      ])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('event', 'evt-1')?.name).toBe('Mine')
    })

    // The pool cache can go while the queue stays: a cache version bump
    // clears it, and so does a repair (SYNC-G-804)
    it('[SYNC-G-101] shows a queued create the cache lost, from its command', async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            object: makeEvent({ name: 'Made offline' }),
          },
        },
      ])
      const pool = useObjectPoolStore()

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('event', 'evt-1')?.name).toBe('Made offline')
      expect(pool.isTemp('evt-1')).toBe(true)
    })

    it('keeps the copy the cache holds of a queued create', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'From the server' })], {
        scope: Scope.workspace('ws-1'),
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            object: makeEvent({ name: 'Made offline' }),
          },
        },
      ])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('event', 'evt-1')?.name).toBe('From the server')
    })

    // Another tab got it from the server and cached it, and nothing newer
    // comes to say so again
    it('[SYNC-G-901] takes a queued create for saved when the cache has the copy of the server', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ updatedAt: '2026-01-01T10:00:01Z' })], {
        scope: Scope.workspace('ws-1'),
        fromCache: true,
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            object: makeEvent({ updatedAt: '2026-01-01T10:00:00Z' }),
          },
        },
      ])

      await useCommandQueueStore().initialize()

      expect(pool.isTemp('evt-1')).toBe(false)
    })

    it('files a queued create the cache lost where it was filed', async () => {
      const scopes = [Scope.workspace('ws-1'), Scope.personal()]
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            object: makeEvent(),
            scopes,
          },
        },
      ])
      const pool = useObjectPoolStore()

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.scopesOf('evt-1')).toEqual(scopes)
    })

    // A start that threw here left the app offline until storage was cleared
    it("[SYNC-G-108] sends a queued create it can't show, and starts anyway", async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { rawApi } = await import('@/api/client')
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'create' as const,
            objectType: 'taskItem' as const,
            objectId: 'item-1',
            object: makeTaskItem({ id: 'item-1' }),
          },
        },
      ])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(rawApi.post).toHaveBeenCalled()
      expect(reporter.reportSyncEvent).toHaveBeenCalledWith('unhandled', {
        messageType: 'queued_command',
      })
    })

    it('[SYNC-G-101] shows a queued update the cache lost, from its command', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Theirs' })], {
        scope: Scope.workspace('ws-1'),
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            pendingId: 'pending-1',
            overlay: { changes: { name: 'Mine' } },
          },
        },
      ])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('event', 'evt-1')?.name).toBe('Mine')
      pool.removePending('pending-1')
      expect(pool.get('event', 'evt-1')?.name).toBe('Theirs')
    })

    it('keeps the overlay the cache holds of a queued update, once', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Theirs' })], {
        scope: Scope.workspace('ws-1'),
      })
      pool.addPending(
        'event',
        'evt-1',
        { name: 'Cached' },
        undefined,
        'pending-1'
      )
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            pendingId: 'pending-1',
            overlay: { changes: { name: 'Mine' } },
          },
        },
      ])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('event', 'evt-1')?.name).toBe('Cached')
      pool.removePending('pending-1')
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
    })

    it('[SYNC-G-404] recomputes a queued update the cache lost against the latest server state', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeDatePoll({ dateRangeIds: ['range-1'] })], {
        scope: Scope.workspace('ws-1'),
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          ...storedCommand('a'),
          optimistic: {
            kind: 'update' as const,
            objectType: 'datePoll' as const,
            objectId: 'poll-1',
            pendingId: 'pending-1',
            overlay: {
              changes: { dateRangeIds: ['mine'] },
              intent: {
                name: 'datePoll.addDateRange',
                args: { dateRangeId: 'mine' },
              },
            },
          },
        },
      ])

      const store = useCommandQueueStore()
      await store.initialize()
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))

      expect(pool.get('datePoll', 'poll-1')?.dateRangeIds).toEqual([
        'range-1',
        'mine',
      ])
    })
  })

  describe('resync on error', () => {
    it('resyncs pendingCount from db when removeCommand fails in enqueue server error path', async () => {
      const store = useCommandQueueStore()
      const serverError = { status: 422, message: 'Validation failed' }
      mockedApi.post.mockRejectedValueOnce(serverError)
      vi.mocked(removeCommand).mockRejectedValueOnce(new Error('IDB failure'))
      vi.mocked(dbCount).mockResolvedValueOnce(2)

      await expect(store.enqueue('POST', '/api/events', {})).rejects.toEqual(
        serverError
      )

      expect(dbCount).toHaveBeenCalled()
      expect(store.pendingCount).toBe(2)
    })

    it('resyncs pendingCount from db when removeCommand fails in processQueue server error path', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 1

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.post.mockRejectedValueOnce(new Error('Server error'))
      vi.mocked(removeCommand).mockRejectedValueOnce(new Error('IDB failure'))
      vi.mocked(dbCount).mockResolvedValueOnce(1)

      await store.processQueue()

      expect(dbCount).toHaveBeenCalled()
      expect(store.pendingCount).toBe(1)
    })

    it('[SYNC-G-601] does not call an accepted change refused when its command cannot be deleted', async () => {
      const store = useCommandQueueStore()
      mockedApi.post.mockResolvedValueOnce(okResponse({ id: 'evt-1' }))
      vi.mocked(removeCommand).mockRejectedValueOnce(new Error('IDB failure'))
      vi.mocked(dbCount).mockResolvedValueOnce(1)

      const response = await store.enqueue('POST', '/api/events', {})

      expect(response.data).toEqual({ id: 'evt-1' })
      expect(store.rejections).toEqual([])
      const id = await vi.mocked(addCommand).mock.results[0]!.value
      expect(store.mutationState(id)).toBe('confirmed')
      expect(store.pendingCount).toBe(1)
    })

    it('[SYNC-G-601] does not call an accepted queued change refused when its command cannot be deleted', async () => {
      const store = useCommandQueueStore()
      const queued = (id: string) => ({
        id,
        method: 'POST' as const,
        path: `/api/${id}`,
        createdAt: 1,
        protocolVersion: 3,
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        queued('cmd-a'),
        queued('cmd-b'),
      ])
      mockedApi.post.mockResolvedValue(okResponse(null))
      vi.mocked(removeCommand).mockRejectedValueOnce(new Error('IDB failure'))

      await store.processQueue()

      expect(store.rejections).toEqual([])
      expect(notificationMocks.showError).not.toHaveBeenCalled()
      expect(store.mutationState('cmd-a')).toBe('confirmed')
      expect(removeCommand).toHaveBeenCalledWith('cmd-b')
    })

    it('resyncs pendingCount from db when an unexpected error escapes processQueue inner loop', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 3
      vi.mocked(getPendingCommands).mockRejectedValueOnce(
        new Error('IDB read failure')
      )
      vi.mocked(dbCount).mockResolvedValueOnce(3)

      await store.processQueue()

      expect(dbCount).toHaveBeenCalled()
      expect(store.pendingCount).toBe(3)
    })

    it('always resyncs pendingCount from db at the end of processQueue', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 1

      const commands = [
        {
          id: 'cmd-a',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ]
      vi.mocked(getPendingCommands).mockResolvedValueOnce(commands)
      mockedApi.post.mockResolvedValueOnce(okResponse(null))
      vi.mocked(dbCount).mockResolvedValueOnce(0)

      await store.processQueue()

      // dbCount is always called to reconcile in-memory count with IndexedDB
      expect(dbCount).toHaveBeenCalled()
      expect(store.pendingCount).toBe(0)
    })

    it('corrects drift in pendingCount if IndexedDB is ahead of in-memory count after processQueue', async () => {
      const store = useCommandQueueStore()
      // Simulate drift: in-memory says 0 but IndexedDB still has 1 item
      store.pendingCount = 0

      vi.mocked(getPendingCommands).mockResolvedValueOnce([])
      // IndexedDB reports 1 item (the in-memory count drifted low)
      vi.mocked(dbCount).mockResolvedValueOnce(1)

      await store.processQueue()

      // pendingCount is corrected upward from IndexedDB ground truth
      expect(store.pendingCount).toBe(1)
    })
  })

  describe('reset', () => {
    it('clears all commands and resets state', async () => {
      const store = useCommandQueueStore()
      store.pendingCount = 5

      await store.reset()

      expect(clearAll).toHaveBeenCalled()
      expect(store.pendingCount).toBe(0)
      expect(store.isProcessing).toBe(false)
    })

    // The rejections shown belong to the user who left (SYNC-G-106)
    it('stops listing the rejections of the user who left', async () => {
      vi.mocked(getPendingCommands).mockResolvedValue([])
      vi.mocked(getRejections).mockResolvedValueOnce([
        {
          id: 'refused',
          label: null,
          reason: 'No longer allowed',
          method: 'PUT',
          path: '/api/events/e1',
          rejectedAt: 1,
        },
      ])
      const store = useCommandQueueStore()
      await store.initialize()
      expect(store.rejections).toHaveLength(1)

      await store.reset()

      expect(store.rejections).toEqual([])
    })
  })

  describe('$reset', () => {
    it('synchronously resets reactive state', () => {
      const store = useCommandQueueStore()
      store.pendingCount = 5
      store.isProcessing = true

      store.$reset()

      expect(store.pendingCount).toBe(0)
      expect(store.isProcessing).toBe(false)
    })
  })
})

describe('commandQueue store — retryable answers', () => {
  beforeEach(() => {
    // Earlier tests in this file leave fake timers installed
    vi.useRealTimers()
    vi.clearAllMocks()
    setActivePinia(createPinia())
    websocketMocks.state = 'disconnected'
  })

  // No vi.restoreAllMocks(): it re-applies the setTimeout spy of an earlier
  // test, whose original is a fake clock's setTimeout.
  afterEach(() => {
    vi.useRealTimers()
  })

  function queuedRename(pendingId: string) {
    return {
      id: 'cmd-a',
      method: 'PUT' as const,
      path: '/api/events/evt-1',
      body: { name: 'Pending' },
      createdAt: 1,
      protocolVersion: 3,
      optimistic: {
        kind: 'update' as const,
        objectType: 'event' as const,
        objectId: 'evt-1',
        pendingId,
      },
    }
  }

  async function replayRenameAnswered(error: {
    status: number
    retryAfterMs?: number
  }) {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Pending' })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queuedRename(pendingId),
    ])
    mockedApi.put.mockRejectedValueOnce({ ...error, message: 'answered' })

    await store.processQueue()

    return pool
  }

  // A 409 with Retry-After is "not yet", not a conflict; the change may
  // well be applied.
  it('[SYNC-G-102] keeps a change when its retry hits the same request still in flight', async () => {
    const pool = await replayRenameAnswered({ status: 409, retryAfterMs: 1000 })

    expect(removeCommand).not.toHaveBeenCalled()
    expect(pool.get('event', 'evt-1')?.name).toBe('Pending')
  })

  it('still rejects a conflict the server does not ask to retry', async () => {
    const pool = await replayRenameAnswered({ status: 409 })

    expect(removeCommand).toHaveBeenCalledWith('cmd-a')
    expect(pool.get('event', 'evt-1')?.name).toBe('Original')
  })

  it('[SYNC-G-601] undoes a rejected change while the commands after it are still being sent', async () => {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects(
      [
        makeEvent({ name: 'Original' }),
        makeEvent({ id: 'evt-2', name: 'Other' }),
      ],
      { scope: Scope.workspace('ws-1') }
    )
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Pending' })
    const laterId = pool.addPending('event', 'evt-2', { name: 'Later' })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queuedRename(pendingId),
      {
        ...queuedRename(laterId),
        id: 'cmd-b',
        path: '/api/events/evt-2',
        body: { name: 'Later' },
        createdAt: 2,
        optimistic: {
          kind: 'update' as const,
          objectType: 'event' as const,
          objectId: 'evt-2',
          pendingId: laterId,
        },
      },
    ])
    mockedApi.put
      .mockRejectedValueOnce({ status: 422, message: 'No' })
      .mockReturnValueOnce(new Promise(() => {}))

    void store.processQueue()
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledTimes(2))

    expect(pool.get('event', 'evt-1')?.name).toBe('Original')
    expect(store.rejections.map((rejection) => rejection.id)).toEqual(['cmd-a'])
  })

  it('[SYNC-G-104] keeps a change queued when the server is rate limiting', async () => {
    const pool = await replayRenameAnswered({ status: 429 })

    expect(removeCommand).not.toHaveBeenCalled()
    expect(pool.get('event', 'evt-1')?.name).toBe('Pending')
  })

  it('[SYNC-G-104] waits as long as the server asks before retrying', async () => {
    vi.useFakeTimers()
    websocketMocks.state = 'authenticated'
    vi.mocked(dbCount).mockResolvedValue(1)
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queuedRename('p-1')])
    mockedApi.put.mockRejectedValueOnce({
      status: 429,
      message: 'slow down',
      retryAfterMs: 45_000,
    })
    mockedApi.put.mockResolvedValue({ data: {}, status: 200 })

    const drain = store.processQueue()
    await vi.advanceTimersByTimeAsync(44_000)
    await drain
    expect(mockedApi.put).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(3_000)
    expect(mockedApi.put).toHaveBeenCalledTimes(2)
    await store.reset()
  })

  async function firstRetryDelay(random: number): Promise<number> {
    setActivePinia(createPinia())
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(random)
    mockedApi.post.mockReset()
    mockedApi.post.mockRejectedValue(new TypeError('Failed to fetch'))
    vi.mocked(getPendingCommands).mockResolvedValue([
      {
        id: 'cmd-0',
        method: 'POST' as const,
        path: '/api/events',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])
    vi.mocked(dbCount).mockResolvedValue(1)
    const store = useCommandQueueStore()

    await expect(store.enqueue('POST', '/api/events', {})).rejects.toThrow(
      CommandQueuedError
    )
    let elapsed = 0
    while (mockedApi.post.mock.calls.length < 2 && elapsed < 120_000) {
      await vi.advanceTimersByTimeAsync(100)
      elapsed += 100
    }
    await store.reset()
    randomSpy.mockRestore()
    return elapsed
  }

  // Clients that fail together (a deploy) must not retry together.
  it('[SYNC-G-1108] spreads command retries with random jitter', async () => {
    vi.useFakeTimers()
    websocketMocks.state = 'authenticated'

    const earliest = await firstRetryDelay(0)
    const latest = await firstRetryDelay(0.999)

    expect(latest - earliest).toBeGreaterThanOrEqual(latest / 2)
  })
})

// An undoable change is queued at once, so it survives a reload, but held
// back until its undo window closes (SYNC-G-101).
describe('commandQueue store — held commands', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.useFakeTimers({ now: 1_000_000 })
    setActivePinia(createPinia())
    vi.clearAllMocks()
    websocketMocks.state = 'authenticated'
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function heldDelete(notBefore: number) {
    return {
      id: 'cmd-held',
      method: 'DELETE' as const,
      path: '/api/expenses/exp-1',
      createdAt: 1_000_000,
      notBefore,
      protocolVersion: 3,
    }
  }

  it('[SYNC-G-101] stores the command at once, without sending it', async () => {
    const store = useCommandQueueStore()

    await store.hold('DELETE', '/api/expenses/exp-1', 5_000)

    expect(addCommand).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'DELETE', notBefore: 1_005_000 })
    )
    expect(mockedApi.delete).not.toHaveBeenCalled()
    expect(store.pendingCount).toBe(1)
  })

  it('[SYNC-G-806] lists a held command with its details as soon as it is stored', async () => {
    const store = useCommandQueueStore()
    vi.mocked(addCommand).mockResolvedValueOnce('cmd-held')
    vi.mocked(getPendingCommands).mockImplementationOnce(
      () => new Promise(() => {})
    )

    void store.hold('DELETE', '/api/expenses/exp-1', 5_000)
    await vi.waitFor(() => expect(store.pendingList).toHaveLength(1))

    expect(store.pendingList[0]).toMatchObject({
      id: 'cmd-held',
      method: 'DELETE',
      path: '/api/expenses/exp-1',
      state: 'queued',
      held: true,
    })
  })

  it('files a held command under the workspace it was made in, as queued', async () => {
    const { useWorkspaceStore } = await import('./workspace')
    useWorkspaceStore().initialize(['ws-A'])
    vi.mocked(addCommand).mockResolvedValueOnce('cmd-held')
    const store = useCommandQueueStore()

    await store.hold('DELETE', '/api/expenses/exp-1', 5_000)

    expect(addCommand).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-A' })
    )
    expect(store.mutationState('cmd-held')).toBe('queued')
  })

  it('[SYNC-G-303] keeps an object deleted under a held command from coming back', async () => {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    const removed = [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }]

    await store.hold('DELETE', '/api/events/evt-1', 5_000, undefined, {
      kind: 'destroy',
      removed,
    })
    pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })

    expect(pool.get('event', 'evt-1')).toBeUndefined()
  })

  it('leaves a held command alone while its window is open', async () => {
    vi.mocked(getPendingCommands).mockResolvedValue([heldDelete(1_005_000)])
    const store = useCommandQueueStore()

    const drain = store.processQueue()
    await vi.advanceTimersByTimeAsync(10)
    await drain

    expect(mockedApi.delete).not.toHaveBeenCalled()
    expect(removeCommand).not.toHaveBeenCalled()
  })

  it('sends a held command once its window closes', async () => {
    vi.mocked(getPendingCommands).mockResolvedValue([heldDelete(1_005_000)])
    mockedApi.delete.mockResolvedValue(okResponse(null))
    const store = useCommandQueueStore()

    await store.hold('DELETE', '/api/expenses/exp-1', 5_000)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(mockedApi.delete).not.toHaveBeenCalled()

    vi.mocked(getPendingCommands).mockResolvedValueOnce([heldDelete(1_005_000)])
    vi.mocked(getPendingCommands).mockResolvedValue([])
    await vi.advanceTimersByTimeAsync(200)
    expect(mockedApi.delete).toHaveBeenCalledOnce()
    expect(removeCommand).toHaveBeenCalledWith('cmd-held')
  })

  it('[SYNC-G-101] sends a held command at once when its undo is let go', async () => {
    vi.mocked(getPendingCommands).mockResolvedValue([heldDelete(1_060_000)])
    mockedApi.delete.mockResolvedValue(okResponse(null))
    const store = useCommandQueueStore()
    vi.mocked(addCommand).mockResolvedValueOnce('cmd-held')
    await store.hold('DELETE', '/api/expenses/exp-1', 60_000)

    vi.mocked(getCommand).mockResolvedValueOnce(heldDelete(1_060_000))
    vi.mocked(getPendingCommands)
      .mockResolvedValueOnce([heldDelete(1_000_000)])
      .mockResolvedValueOnce([heldDelete(1_000_000)])
      .mockResolvedValue([])
    await store.releaseHeld('cmd-held')
    await vi.advanceTimersByTimeAsync(10)

    expect(setNotBefore).toHaveBeenCalledWith('cmd-held', 1_000_000)
    expect(mockedApi.delete).toHaveBeenCalledOnce()
  })

  it('lets go of nothing for a command it does not hold', async () => {
    vi.mocked(getCommand).mockResolvedValueOnce(undefined)
    const store = useCommandQueueStore()

    await store.releaseHeld('nope')

    expect(setNotBefore).not.toHaveBeenCalled()
  })

  it('[SYNC-G-101] sends a held command left over from before a reload', async () => {
    vi.setSystemTime(1_010_000)
    vi.mocked(getPendingCommands).mockResolvedValueOnce([heldDelete(1_005_000)])
    vi.mocked(getPendingCommands).mockResolvedValueOnce([heldDelete(1_005_000)])
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.delete.mockResolvedValue(okResponse(null))
    const store = useCommandQueueStore()

    await store.initialize()
    await vi.advanceTimersByTimeAsync(10)

    expect(mockedApi.delete).toHaveBeenCalledOnce()
    vi.mocked(dbCount).mockResolvedValue(0)
  })

  // A held command isn't numbered until its window closes, so a change
  // made meanwhile can go ahead of it
  it('sends a new change directly while a held command waits', async () => {
    vi.mocked(getPendingCommands).mockResolvedValue([heldDelete(1_005_000)])
    mockedApi.put.mockResolvedValue(okResponse({ saved: true }))
    const store = useCommandQueueStore()
    await store.hold('DELETE', '/api/expenses/exp-1', 5_000)

    const response = await store.enqueue('PUT', '/api/events/evt-1', {
      name: 'Renamed',
    })

    expect(response.data).toEqual({ saved: true })
  })

  it('sends a new change directly while a held command from before a reload waits', async () => {
    vi.mocked(getPendingCommands).mockResolvedValue([heldDelete(1_005_000)])
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.put.mockResolvedValue(okResponse({ saved: true }))
    const store = useCommandQueueStore()
    await store.initialize()
    await vi.advanceTimersByTimeAsync(10)

    const response = await store.enqueue('PUT', '/api/events/evt-1', {
      name: 'Renamed',
    })

    expect(response.data).toEqual({ saved: true })
    vi.mocked(dbCount).mockResolvedValue(0)
  })

  it('[SYNC-G-401] queues a new change behind an unsent command from before a reload', async () => {
    const leftover = {
      id: 'cmd-left',
      method: 'PUT' as const,
      path: '/api/events/evt-1',
      body: { name: 'First' },
      createdAt: 1_000_000,
      protocolVersion: 3,
    }
    vi.mocked(getPendingCommands).mockResolvedValue([leftover])
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.put.mockRejectedValue(new TypeError('Failed to fetch'))
    const store = useCommandQueueStore()
    await store.initialize()
    await vi.advanceTimersByTimeAsync(10)
    mockedApi.put.mockClear()

    await expect(
      store.enqueue('PUT', '/api/events/evt-1', { name: 'Second' })
    ).rejects.toThrow(CommandQueuedError)
    expect(mockedApi.put).not.toHaveBeenCalledWith(
      '/api/events/evt-1',
      { name: 'Second' },
      expect.anything()
    )
    vi.mocked(dbCount).mockResolvedValue(0)
  })

  it('cancels a held command whose window is still open', async () => {
    vi.mocked(getCommand).mockResolvedValue(heldDelete(1_005_000))
    const store = useCommandQueueStore()
    store.pendingCount = 1

    const cancelled = await store.cancelHeld('cmd-held')

    expect(cancelled).toBe(true)
    expect(removeCommand).toHaveBeenCalledWith('cmd-held')
  })

  // Signing out deletes the queue, so a change still in its undo window
  // goes now rather than never
  it('sends a held command at once when asked to send everything', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([heldDelete(1_005_000)])
    vi.mocked(getPendingCommands).mockResolvedValue([])
    mockedApi.delete.mockResolvedValue(okResponse(null))
    const store = useCommandQueueStore()

    const sending = store.sendEverythingNow()
    await vi.advanceTimersByTimeAsync(10)
    await sending

    expect(mockedApi.delete).toHaveBeenCalledOnce()
    expect(removeCommand).toHaveBeenCalledWith('cmd-held')
  })

  it('waits for a send already under way when asked to send everything', async () => {
    const sent = heldDelete(0)
    vi.mocked(getPendingCommands).mockResolvedValueOnce([sent])
    vi.mocked(getPendingCommands).mockResolvedValue([])
    mockedApi.delete.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(okResponse(null)), 1_000)
        )
    )
    const store = useCommandQueueStore()
    void store.processQueue()
    await vi.advanceTimersByTimeAsync(10)

    let done = false
    void store.sendEverythingNow().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(500)
    expect(done).toBe(false)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(done).toBe(true)
    expect(removeCommand).toHaveBeenCalledWith('cmd-held')
  })

  it('refuses to cancel a command that may already have been sent', async () => {
    vi.setSystemTime(1_006_000)
    vi.mocked(getCommand).mockResolvedValue(heldDelete(1_005_000))
    const store = useCommandQueueStore()

    const cancelled = await store.cancelHeld('cmd-held')

    expect(cancelled).toBe(false)
    expect(removeCommand).not.toHaveBeenCalled()
  })
})

// A change ends its pending state once every followed scope it changed has
// confirmed it (SYNC-G-403); one that changed no followed scope has nothing
// to wait for, so its success ends it.
describe('commandQueue store — confirmation', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    websocketMocks.state = 'disconnected'
  })

  it("[SYNC-G-403] ends a replayed change's pending state when it changed no scope this client follows", async () => {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Renamed' })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-a',
        method: 'PUT' as const,
        path: '/api/events/evt-1',
        body: { name: 'Renamed' },
        createdAt: 1,
        protocolVersion: 3,
        optimistic: {
          kind: 'update' as const,
          objectType: 'event' as const,
          objectId: 'evt-1',
          pendingId,
        },
      },
    ])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await store.processQueue()

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  it("[SYNC-G-403] ends a direct change's pending state when it changed no scope this client follows", async () => {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Renamed' })
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await store.enqueue(
      'PUT',
      '/api/events/evt-1',
      { name: 'Renamed' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId,
      }
    )

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  it('[SYNC-G-111] drops pending changes whose command is gone, on start', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    pool.addPending('event', 'evt-1', { name: 'Orphaned' })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([])

    await useCommandQueueStore().initialize()

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })
})

// Mutation numbers (doc/sync/protocol-redesign.md, section 3): numbered on
// first send, the same numbers on every resend, one command in flight at
// a time and in order, never merged.
describe('commandQueue store — mutation numbers', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    // Earlier tests leave persistent implementations behind
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    vi.mocked(dbCount).mockReset().mockResolvedValue(0)
    mockedApi.put.mockReset()
    websocketMocks.state = 'disconnected'
  })

  function queued(id: string, extra: Record<string, unknown> = {}) {
    return {
      id,
      method: 'PUT' as const,
      path: `/api/events/${id}`,
      body: { name: id },
      createdAt: 1,
      protocolVersion: 3,
      ...extra,
    }
  }

  describe('[SYNC-G-304] a queued create, against a reset that lacks its object', () => {
    const scope = Scope.workspace('ws-1')
    function create(extra: Record<string, unknown> = {}) {
      return queued('a', {
        method: 'POST' as const,
        path: '/api/events',
        optimistic: {
          kind: 'create' as const,
          objectType: 'event' as const,
          objectId: 'evt-new',
          object: makeEvent({ id: 'evt-new' }),
          scopes: [scope],
        },
        ...extra,
      })
    }
    function shownAfterReset(confirmedUpTo: number): boolean {
      const pool = useObjectPoolStore()
      pool.replaceScope(scope, [])
      pool.forgetProcessedCreates(scope, confirmedUpTo)
      return pool.get('event', 'evt-new') !== undefined
    }

    it('goes once the reset includes the number it was sent with: deleted since', async () => {
      useObjectPoolStore().set(makeEvent({ id: 'evt-new' }), {
        scope,
        isTemp: true,
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([create()])
      mockedApi.post
        .mockReset()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await useCommandQueueStore().processQueue()
      const [, , options] = mockedApi.post.mock.calls[0]!
      const sentAs = options.syncMutation.mutationId

      expect([shownAfterReset(sentAs - 1), shownAfterReset(sentAs)]).toEqual([
        true,
        false,
      ])
    })

    it('keeps the number of its create when a later change to it is sent', async () => {
      useObjectPoolStore().set(makeEvent({ id: 'evt-new' }), {
        scope,
        isTemp: true,
      })
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        create(),
        queued('b', {
          optimistic: {
            kind: 'update' as const,
            objectType: 'event' as const,
            objectId: 'evt-new',
            pendingId: 'p-1',
          },
        }),
      ])
      mockedApi.post.mockReset().mockResolvedValueOnce(okResponse(null))
      mockedApi.put.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      useObjectPoolStore().markTemp('evt-new')
      await useCommandQueueStore().processQueue()
      const [, , options] = mockedApi.post.mock.calls[0]!

      expect(shownAfterReset(options.syncMutation.mutationId)).toBe(false)
    })

    it('goes after a restart too, by the number stored with it', async () => {
      vi.mocked(getPendingCommands).mockResolvedValue([
        create({ clientId: 'client-1', mutationId: 7 }),
      ])
      await useCommandQueueStore().initialize()

      expect([shownAfterReset(6), shownAfterReset(7)]).toEqual([true, false])
    })
  })

  it('[SYNC-G-107] numbers a command before first sending it, and resends it with the same numbers', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queued('a')])
    mockedApi.put.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await store.processQueue()

    expect(assignMutationId).toHaveBeenCalledWith('a')
    const [, , firstOptions] = mockedApi.put.mock.calls[0]!
    expect(firstOptions.syncMutation).toMatchObject({ clientId: 'client-1' })

    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a', firstOptions.syncMutation),
    ])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    await store.processQueue()

    const [, , secondOptions] = mockedApi.put.mock.calls[1]!
    expect(secondOptions.syncMutation).toMatchObject(firstOptions.syncMutation)
    expect(assignMutationId).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-107] sends queued commands one by one, never merged', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a', { path: '/api/events/x' }),
      queued('b', { path: '/api/events/x' }),
    ])
    mockedApi.put.mockResolvedValue(okResponse(null))

    await store.processQueue()

    expect(mockedApi.put.mock.calls.map((c) => c[1])).toEqual([
      { name: 'a' },
      { name: 'b' },
    ])
  })

  it('[SYNC-G-401] keeps a new change behind a queued one', async () => {
    const store = useCommandQueueStore()
    store.pendingCount = 1
    vi.mocked(getPendingCommands).mockResolvedValue([queued('older')])
    mockedApi.put.mockImplementation(() => new Promise(() => {}))

    await expect(
      store.enqueue('PUT', '/api/events/other', { name: 'newer' })
    ).rejects.toThrow(CommandQueuedError)

    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalled())
    expect(mockedApi.put.mock.calls[0]![1]).toEqual({ name: 'older' })
    mockedApi.put.mockReset()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
  })

  it('[SYNC-G-401] keeps a new change waiting while another is in flight', async () => {
    const store = useCommandQueueStore()
    let answerFirst!: (value: unknown) => void
    mockedApi.put.mockImplementationOnce(
      () => new Promise((resolve) => (answerFirst = resolve))
    )
    vi.mocked(dbCount).mockResolvedValue(1)

    const first = store.enqueue('PUT', '/api/events/a', { name: 'first' })
    await new Promise((r) => setTimeout(r, 0))
    const second = store.enqueue('PUT', '/api/events/b', { name: 'second' })

    await expect(second).rejects.toThrow(CommandQueuedError)
    expect(mockedApi.put).toHaveBeenCalledOnce()

    answerFirst(okResponse(null))
    await first
    vi.mocked(dbCount).mockResolvedValue(0)
  })

  it('acknowledges the latest outcome on the next request', async () => {
    const store = useCommandQueueStore()
    mockedApi.put.mockResolvedValue(okResponse(null))
    vi.mocked(getPendingCommands).mockResolvedValue([])

    await store.enqueue('PUT', '/api/events/a', { name: 'a' })
    await store.enqueue('PUT', '/api/events/b', { name: 'b' })

    const firstNumber = mockedApi.put.mock.calls[0]![2].syncMutation.mutationId
    expect(mockedApi.put.mock.calls[1]![2].syncMutation.ackedMutationId).toBe(
      firstNumber
    )
  })

  // A reset starts a new client numbering from 1; acknowledging the old
  // client's numbers would make the server forget the new one's outcomes
  it('acknowledges nothing after a reset until the new client has an outcome', async () => {
    const store = useCommandQueueStore()
    mockedApi.put.mockResolvedValue(okResponse(null))

    await store.enqueue('PUT', '/api/events/a', { name: 'a' })
    await store.reset()
    await store.enqueue('PUT', '/api/events/b', { name: 'b' })

    expect(
      mockedApi.put.mock.calls[1]![2].syncMutation.ackedMutationId
    ).toBeUndefined()
  })

  it('numbers a command that has a client but no mutation number', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a', { clientId: 'client-old' }),
    ])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await store.processQueue()

    expect(assignMutationId).toHaveBeenCalledWith('a')
  })

  // Pulls carry it, so sync messages can say what they confirm
  it('tells the socket which client numbered what it sends', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queued('a')])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await store.processQueue()

    expect(websocketMocks.setClientId).toHaveBeenCalledWith('client-1')
  })
})

// Confirmation by tag (doc/sync/protocol-redesign.md, section 4): the
// response says which scopes the mutation changed; the change stays
// pending until a sync message for each followed scope includes it.
describe('commandQueue store — confirmation by tag', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    mockedApi.put.mockReset()
    websocketMocks.state = 'disconnected'
    websocketMocks.followed = ['workspace:ws-1']
  })

  afterEach(() => {
    vi.useRealTimers()
    websocketMocks.followed = []
  })

  async function renameConfirmedBy(syncScopes: string[]) {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Renamed' })
    mockedApi.put.mockResolvedValueOnce({ data: null, status: 200, syncScopes })
    await store.enqueue(
      'PUT',
      '/api/events/evt-1',
      { name: 'Renamed' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId,
      }
    )
    const mutationId = mockedApi.put.mock.calls[0]![2].syncMutation.mutationId
    return { pool, mutationId }
  }

  it('[SYNC-G-403] keeps the change pending until server state including it arrives', async () => {
    const { pool, mutationId } = await renameConfirmedBy(['workspace:ws-1'])
    expect(pool.hasPending('event', 'evt-1')).toBe(true)

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [mutationId],
      reset: false,
    })

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  it('[SYNC-G-806] counts a correction when the confirmed state differs from what the change showed', async () => {
    const { pool, mutationId } = await renameConfirmedBy(['workspace:ws-1'])
    pool.importObjects(
      [
        makeEvent({
          name: 'Renamed by someone',
          updatedAt: '2099-01-01T00:00:00.000Z',
        }),
      ],
      { scope: Scope.workspace('ws-1') }
    )

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [mutationId],
      reset: false,
    })

    expect(pool.corrections).toBe(1)
  })

  it('[SYNC-G-403] is not confirmed by a message that does not include it', async () => {
    const { pool } = await renameConfirmedBy(['workspace:ws-1'])

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [],
      reset: false,
    })

    expect(pool.hasPending('event', 'evt-1')).toBe(true)
  })

  it('is confirmed by a reset whose snapshot includes it', async () => {
    const { pool, mutationId } = await renameConfirmedBy(['workspace:ws-1'])

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [],
      confirmedUpTo: mutationId,
      reset: true,
    })

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  // The snapshot can be taken just before the mutation commits
  it('is not confirmed by a reset whose snapshot predates it', async () => {
    const { pool, mutationId } = await renameConfirmedBy(['workspace:ws-1'])

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [],
      confirmedUpTo: mutationId - 1,
      reset: true,
    })

    expect(pool.hasPending('event', 'evt-1')).toBe(true)
  })

  // The poke follows the commit, so the sync message can beat the response
  it('is confirmed by a sync message that arrived before the response', async () => {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Renamed' })
    mockedApi.put.mockImplementationOnce(async (_path, _body, options) => {
      emitSyncApplied({
        scope: Scope.workspace('ws-1'),
        confirmedMutations: [options.syncMutation.mutationId],
        reset: false,
      })
      return { data: null, status: 200, syncScopes: ['workspace:ws-1'] }
    })

    await store.enqueue(
      'PUT',
      '/api/events/evt-1',
      { name: 'Renamed' },
      { kind: 'update', objectType: 'event', objectId: 'evt-1', pendingId }
    )

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  it('[SYNC-G-1008] stops counting a confirmed change as awaiting, and leaves no timer behind', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    const { mutationId } = await renameConfirmedBy(['workspace:ws-1'])
    expect(store.awaitingCount).toBe(1)

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [mutationId],
      reset: false,
    })
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [mutationId],
      reset: false,
    })

    const commandId = await vi.mocked(addCommand).mock.results[0]!.value
    expect(store.awaitingCount).toBe(0)
    expect(store.mutationState(commandId)).toBe('confirmed')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('[SYNC-G-1008] stops counting a change as awaiting once its wait runs out', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    websocketMocks.state = 'authenticated'
    const store = useCommandQueueStore()
    await renameConfirmedBy(['workspace:ws-1'])

    await vi.advanceTimersByTimeAsync(20_000)

    expect(store.awaitingCount).toBe(0)
  })

  it('ends at once when the mutation changed nothing this client follows', async () => {
    const { pool } = await renameConfirmedBy(['workspace:ws-other'])

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
    const commandId = await vi.mocked(addCommand).mock.results[0]!.value
    expect(useCommandQueueStore().mutationState(commandId)).toBe('confirmed')
  })

  it('[SYNC-G-407] pulls the scope again when the confirming state is late', async () => {
    vi.useFakeTimers()
    websocketMocks.state = 'authenticated'
    await renameConfirmedBy(['workspace:ws-1'])

    await vi.advanceTimersByTimeAsync(10_000)

    expect(websocketMocks.pullScope).toHaveBeenCalledWith('workspace:ws-1')
  })

  // After a workspace switch, pulling the old one would follow it again
  it('ends a late confirmation for a scope this client stopped following', async () => {
    vi.useFakeTimers()
    websocketMocks.state = 'authenticated'
    const { pool } = await renameConfirmedBy(['workspace:ws-1'])
    websocketMocks.followed = ['workspace:ws-2']

    await vi.advanceTimersByTimeAsync(10_000)

    expect(websocketMocks.pullScope).not.toHaveBeenCalledWith('workspace:ws-1')
    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  it('ends the pending state after a second wait while connected, so nothing stays pending for ever', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    websocketMocks.state = 'authenticated'
    const { pool } = await renameConfirmedBy(['workspace:ws-1'])

    await vi.advanceTimersByTimeAsync(20_000)

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
    warn.mockRestore()
  })

  it('[SYNC-G-407] keeps a change unconfirmed while the socket is down', async () => {
    vi.useFakeTimers()
    websocketMocks.state = 'authenticated'
    const { pool } = await renameConfirmedBy(['workspace:ws-1'])

    // The response arrived, then the connection died before the
    // confirming message
    websocketMocks.state = 'disconnected'
    await vi.advanceTimersByTimeAsync(60_000)

    expect(pool.hasPending('event', 'evt-1')).toBe(true)
  })

  describe('[SYNC-G-303] a response that comes after the stream moved past it', () => {
    const scope = Scope.workspace('ws-1')
    const created = makeEvent({ id: 'evt-new' })

    // The create's first response was lost; the stream brought the create,
    // then another device's delete, before the resend's stored answer came
    async function createAnsweredAfterDelete({
      included = 0,
      resent = false,
      loaded = false,
    } = {}) {
      const store = useCommandQueueStore()
      const pool = useObjectPoolStore()
      const actual = await vi.importActual<
        typeof import('@/api/processPoolResponse')
      >('@/api/processPoolResponse')
      vi.mocked(processPoolResponse).mockImplementationOnce(
        actual.processPoolResponse
      )
      pool.set(created, { scope, isTemp: true })
      mockedApi.post.mockImplementationOnce(async (_path, _body, options) => {
        const upTo = options.syncMutation.mutationId + included
        if (loaded) {
          // A whole load, as after a restart, that lacks it
          pool.replaceScope(scope, [])
          pool.forgetProcessedCreates(scope, upTo)
          emitSyncApplied({
            scope,
            confirmedMutations: [],
            confirmedUpTo: upTo,
            reset: true,
          })
        } else {
          pool.applyUpdate(scope, {
            kind: 'merge',
            objects: [],
            deleted: [{ objectType: 'event', id: 'evt-new' }],
          })
          emitSyncApplied({
            scope,
            confirmedMutations: [upTo],
            reset: false,
          })
        }
        return {
          data: { objects: [created], objectScopes: { 'evt-new': [scope] } },
          status: 200,
          syncScopes: [scope],
        }
      })
      const optimistic = {
        kind: 'create' as const,
        objectType: 'event' as const,
        objectId: 'evt-new',
      }
      if (resent) {
        vi.mocked(getPendingCommands).mockResolvedValueOnce([
          {
            id: 'cmd-a',
            method: 'POST',
            path: '/api/events',
            body: { id: 'evt-new' },
            createdAt: 1,
            protocolVersion: 3,
            optimistic,
          },
        ])
        await store.processQueue()
      } else {
        await store.enqueue(
          'POST',
          '/api/events',
          { id: 'evt-new' },
          optimistic
        )
      }
      return pool.get('event', 'evt-new')
    }

    it('keeps the object deleted once the stream included the create', async () => {
      expect(await createAnsweredAfterDelete()).toBeUndefined()
    })

    it('keeps it deleted when the answer is to a resend from the queue', async () => {
      expect(await createAnsweredAfterDelete({ resent: true })).toBeUndefined()
    })

    it('keeps it deleted when a whole load included the create', async () => {
      expect(await createAnsweredAfterDelete({ loaded: true })).toBeUndefined()
    })

    // Only a stream that included the create holds newer state than its
    // answer
    it('shows the answer when the stream included only earlier changes', async () => {
      expect(await createAnsweredAfterDelete({ included: -1 })).toBeDefined()
    })
  })
})

describe('commandQueue store — client identity', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('names its client to the sync connection on start', async () => {
    vi.mocked(ensureClientId).mockResolvedValueOnce('client-7')

    await useCommandQueueStore().initialize()

    expect(websocketMocks.setClientId).toHaveBeenCalledWith('client-7')
  })

  it('[SYNC-G-106] shows nothing when the session ends while it reads the queue', async () => {
    vi.mocked(getPendingCommands).mockImplementationOnce(async () => {
      countSessionEnd()
      return [
        {
          id: 'cmd-1',
          method: 'POST' as const,
          path: '/api/events',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
          optimistic: {
            kind: 'create' as const,
            objectType: 'event' as const,
            objectId: 'evt-1',
            object: makeEvent(),
          },
        },
      ]
    })
    const store = useCommandQueueStore()

    await store.initialize()

    expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
    expect(store.pendingList).toEqual([])
    expect(rawApi.post).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] makes no client when the session has ended meanwhile', async () => {
    vi.mocked(getRejections).mockImplementationOnce(async () => {
      countSessionEnd()
      return []
    })

    await useCommandQueueStore().initialize()

    expect(ensureClientId).not.toHaveBeenCalled()
  })

  // Reading them first would miss a change made while the client is stored
  it('reads the queued changes after it has its client', async () => {
    vi.mocked(ensureClientId).mockImplementationOnce(async () => {
      expect(getPendingCommands).not.toHaveBeenCalled()
      return 'client-7'
    })

    await useCommandQueueStore().initialize()

    expect(getPendingCommands).toHaveBeenCalled()
    expect(websocketMocks.setClientId).toHaveBeenCalledWith('client-7')
  })

  describe('when a client cannot be stored', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.mocked(ensureClientId).mockRejectedValueOnce(new Error('disk full'))
    })

    it('starts without one', async () => {
      await useCommandQueueStore().initialize()

      expect(getPendingCommands).toHaveBeenCalled()
      expect(websocketMocks.setClientId).not.toHaveBeenCalled()
    })

    it('names the one it already has', async () => {
      vi.mocked(currentClientId).mockResolvedValueOnce('client-7')

      await useCommandQueueStore().initialize()

      expect(websocketMocks.setClientId).toHaveBeenCalledWith('client-7')
    })
  })
})

describe('commandQueue store — issuer', () => {
  function sentAs(): unknown {
    return mockedApi.put.mock.calls[0]![2].syncMutation.userId
  }

  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    mockedApi.put.mockReset()
    localStorage.setItem('tayaway_last_user_id', 'user-1')
  })

  afterEach(() => {
    shown.userId = null
    localStorage.removeItem('tayaway_last_user_id')
  })

  it("[SYNC-G-106] takes no change for a user whose storage it isn't any more", async () => {
    shown.userId = 'user-1'
    localStorage.setItem('tayaway_last_user_id', 'user-2')
    const queue = useCommandQueueStore()
    const onStored = vi.fn()

    await expect(
      queue.enqueue('PUT', '/api/events/1', {}, undefined, { onStored })
    ).rejects.toThrow('signed in or out in another tab')
    await expect(queue.hold('DELETE', '/api/events/1', 5_000)).rejects.toThrow(
      'signed in or out in another tab'
    )

    expect(addCommand).not.toHaveBeenCalled()
    expect(onStored).not.toHaveBeenCalled()
    expect(queue.pendingCount).toBe(0)
  })

  it('[SYNC-G-113] records who issued a command', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await useCommandQueueStore().enqueue('PUT', '/api/events/1', {})

    expect(addCommand).toHaveBeenCalledWith(
      expect.objectContaining({ issuerUserId: 'user-1' })
    )
  })

  // So the server can refuse it when the session is another user's by now
  it('[SYNC-G-106] tells the server who made a change', async () => {
    mockedApi.put.mockResolvedValue(okResponse(null))

    await useCommandQueueStore().enqueue('PUT', '/api/events/1', {})

    expect(sentAs()).toBe('user-1')
  })

  it.each([
    ['its maker', { issuerUserId: 'user-1' }],
    ['the owner of the queue when it was stored without one', {}],
  ])(
    '[SYNC-G-106] sends a stored change in the name of %s',
    async (_whose, command) => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-1',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
          ...command,
        },
      ])
      mockedApi.put.mockResolvedValue(okResponse(null))

      await useCommandQueueStore().processQueue()

      expect(sentAs()).toBe('user-1')
    }
  )

  describe("when the server refuses a change as another user's", () => {
    beforeEach(() => {
      mockedApi.put.mockRejectedValueOnce({
        status: 409,
        retryAfterMs: 5_000,
        refusedAsAnothers: true,
      })
    })

    it('[SYNC-G-106] finds out who is signed in, keeping a new change', async () => {
      await expect(
        useCommandQueueStore().enqueue('PUT', '/api/events/1', {})
      ).rejects.toThrow(CommandQueuedError)

      expect(shown.checkSession).toHaveBeenCalledOnce()
      expect(removeCommand).not.toHaveBeenCalled()
    })

    it('[SYNC-G-106] finds out who is signed in, keeping a stored change', async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        {
          id: 'cmd-1',
          method: 'PUT' as const,
          path: '/api/events/1',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])

      await useCommandQueueStore().processQueue()

      expect(shown.checkSession).toHaveBeenCalledOnce()
      expect(removeCommand).not.toHaveBeenCalled()
    })
  })

  it("[SYNC-G-106] never sends another user's command", async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-other',
        method: 'PUT' as const,
        path: '/api/events/1',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
        issuerUserId: 'user-2',
      },
    ])

    await useCommandQueueStore().processQueue()

    expect(mockedApi.put).not.toHaveBeenCalled()
  })
})

// OQ-9: a persistent list of failed mutations until acknowledged, keeping
// the request so the user can retry or copy it (SYNC-G-601)
describe('commandQueue store — rejections', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    mockedApi.put.mockReset()
    websocketMocks.state = 'disconnected'
  })

  function queuedRename() {
    return {
      id: 'cmd-a',
      method: 'PUT' as const,
      path: '/api/events/evt-1',
      body: { name: 'Mine' },
      createdAt: 1,
      protocolVersion: 3,
      optimistic: {
        kind: 'update' as const,
        objectType: 'event' as const,
        objectId: 'evt-1',
        pendingId: 'p-1',
      },
    }
  }

  it('[SYNC-G-601] keeps a rejected change with its reason and request', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedRename()])
    mockedApi.put.mockRejectedValueOnce({
      status: 422,
      message: 'Name is taken',
    })
    const store = useCommandQueueStore()

    await store.processQueue()

    const rejection = {
      id: 'cmd-a',
      label: 'event',
      reason: 'Name is taken',
      method: 'PUT',
      path: '/api/events/evt-1',
      body: { name: 'Mine' },
      objectType: 'event',
      objectId: 'evt-1',
      mutationId: expect.any(Number),
      rejectedAt: expect.any(Number),
    }
    expect(addRejection).toHaveBeenCalledWith(rejection)
    expect(store.rejections).toEqual([rejection])
  })

  it('[SYNC-G-1003] names the object a rejected change was for', async () => {
    useObjectPoolStore().set(makeEvent({ id: 'evt-1', name: 'Weekend away' }), {
      scope: Scope.workspace('ws-1'),
    })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedRename()])
    mockedApi.put.mockRejectedValueOnce({ status: 403, message: 'Not yours' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]!.label).toBe('event “Weekend away”')
  })

  it('[SYNC-G-1104] keeps the number a change was refused under', async () => {
    vi.mocked(assignMutationId).mockResolvedValueOnce({
      clientId: 'client-1',
      mutationId: 41,
    })
    mockedApi.put.mockRejectedValueOnce({ status: 403, message: 'Not yours' })
    const store = useCommandQueueStore()

    await expect(
      store.enqueue('PUT', '/api/events/evt-1', { name: 'Mine' })
    ).rejects.toMatchObject({ status: 403 })

    expect(store.rejections[0]!.mutationId).toBe(41)
  })

  it('[SYNC-G-1104] keeps the number a queued change was refused under', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedRename()])
    vi.mocked(assignMutationId).mockResolvedValueOnce({
      clientId: 'client-1',
      mutationId: 42,
    })
    mockedApi.put.mockRejectedValueOnce({ status: 403, message: 'Not yours' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]!.mutationId).toBe(42)
  })

  it('[SYNC-G-112] drains a backlog of any size one change per request', async () => {
    const backlog = Array.from({ length: 300 }, (_, n) => ({
      id: `cmd-${n}`,
      method: 'PUT' as const,
      path: `/api/events/evt-${n}`,
      body: { name: `Name ${n}` },
      createdAt: n,
      protocolVersion: 3,
    }))
    vi.mocked(getPendingCommands).mockResolvedValueOnce(backlog)
    mockedApi.put.mockResolvedValue(okResponse(null))
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(mockedApi.put.mock.calls.map((call) => [call[0], call[1]])).toEqual(
      backlog.map((command) => [command.path, command.body])
    )
  }, 30_000)

  it('[SYNC-G-703] settles a queued change for something the user can no longer reach, and never retries it', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedRename()])
    mockedApi.put.mockRejectedValueOnce({ status: 403, message: 'Not yours' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(removeCommand).toHaveBeenCalledOnce()
    expect(store.rejections).toHaveLength(1)
    expect(store.retryScheduled).toBe(false)
    expect(mockedApi.put).toHaveBeenCalledOnce()
  })

  it('keeps what a rejected update changed and what it changed from, to retry it', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-u',
        method: 'PUT' as const,
        path: '/api/task-lists/l-1/items/t-1',
        body: { assignee_user_id: 'u-2' },
        createdAt: 1,
        protocolVersion: 3,
        optimistic: {
          kind: 'update' as const,
          objectType: 'taskItem' as const,
          objectId: 't-1',
          pendingId: 'p-1',
          base: { assigneeUserId: null },
          replaced: { assigneeUserId: 'u-1' },
          overlay: { changes: { assigneeUserId: 'u-2' } },
        },
      },
    ])
    mockedApi.put.mockRejectedValueOnce({ status: 403, message: 'No' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]).toMatchObject({
      changes: { assigneeUserId: 'u-2' },
      base: { assigneeUserId: null },
      replaced: { assigneeUserId: 'u-1' },
    })
  })

  it('keeps no change of a rejected command that did more than one update: retried as it was', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-u',
        method: 'POST' as const,
        path: '/api/date-polls/p-1/ranges',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
        optimistic: [
          {
            kind: 'create' as const,
            objectType: 'dateRange' as const,
            objectId: 'r-1',
          },
          {
            kind: 'update' as const,
            objectType: 'datePoll' as const,
            objectId: 'p-1',
            pendingId: 'p-1',
            base: { dateRangeIds: [] },
            overlay: { changes: { dateRangeIds: ['r-1'] } },
          },
        ],
      },
    ])
    mockedApi.post.mockRejectedValueOnce({ status: 422, message: 'No' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]!.changes).toBeUndefined()
  })

  it('keeps no change of a rejected command that was not certain, and keeps that it was not', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-u',
        method: 'PUT' as const,
        path: '/api/attendances/a-1',
        body: { status: 'going' },
        createdAt: 1,
        protocolVersion: 3,
        workspaceId: 'ws-2',
        contested: true,
        optimistic: {
          kind: 'update' as const,
          objectType: 'attendance' as const,
          objectId: 'a-1',
          pendingId: 'p-1',
          base: { status: null },
          overlay: { changes: { status: 'going' } },
        },
      },
    ])
    mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'No' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]).toMatchObject({
      contested: true,
      workspaceId: 'ws-2',
    })
    expect(store.rejections[0]!.changes).toBeUndefined()
  })

  it('[SYNC-G-1003] names a rejected delete by what it removed', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-d',
        method: 'DELETE' as const,
        path: '/api/task-items/t-1',
        createdAt: 1,
        protocolVersion: 3,
        optimistic: {
          kind: 'destroy' as const,
          removed: [
            {
              object: makeTaskItem({ id: 't-1', content: 'Tent' }),
              scopes: [],
            },
          ],
        },
      },
    ])
    mockedApi.delete.mockRejectedValueOnce({ status: 403, message: 'No' })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]!.label).toBe('task item “Tent”')
  })

  it('[SYNC-G-1003] names a waiting change by its object, skipping a blank name', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeEvent({ id: 'evt-1', name: ' ', description: 'Dinner' }), {
      scope: Scope.workspace('ws-1'),
    })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedRename()])
    const store = useCommandQueueStore()

    await store.refreshPending()

    expect(store.pendingList[0]!.label).toBe('event “Dinner”')
  })

  it('[SYNC-G-1003] names a change of several objects by the first that has a name', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeEvent({ id: 'evt-1', name: 'Dinner' }), {
      scope: Scope.workspace('ws-1'),
    })
    const unnamed = {
      kind: 'update' as const,
      objectType: 'event' as const,
      objectId: 'evt-gone',
      pendingId: 'p-0',
    }
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        ...queuedRename(),
        optimistic: [unnamed, queuedRename().optimistic],
      },
    ])
    const store = useCommandQueueStore()

    await store.refreshPending()

    expect(store.pendingList[0]!.label).toBe('event “Dinner”')
  })

  it('[SYNC-G-1003] gives no name to a delete that recorded nothing it removed, rather than failing', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-d',
        method: 'DELETE' as const,
        path: '/api/task-items/t-1',
        createdAt: 1,
        protocolVersion: 3,
        optimistic: { kind: 'destroy' as const, removed: [] },
      },
    ])
    const store = useCommandQueueStore()

    await store.refreshPending()

    expect(store.pendingList[0]!.label).toBeNull()
  })

  it('[SYNC-G-604] says when someone else changed it first', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedRename()])
    mockedApi.put.mockRejectedValueOnce({
      status: 422,
      message: 'Name is taken',
      conflictBy: 'Alex',
    })
    const store = useCommandQueueStore()

    await store.processQueue()

    expect(store.rejections[0]!.reason).toBe(
      'Name is taken (Alex changed it first)'
    )
  })

  it('[SYNC-G-601] [SYNC-G-1003] shows rejections from before a reload until they are acknowledged', async () => {
    vi.mocked(getRejections).mockResolvedValueOnce([
      {
        id: 'cmd-old',
        label: 'event',
        reason: 'Gone',
        method: 'PUT',
        path: '/x',
        rejectedAt: 1,
      },
    ])
    const store = useCommandQueueStore()
    await store.initialize()
    expect(store.rejections.map((r) => r.id)).toEqual(['cmd-old'])

    await store.acknowledgeRejection('cmd-old')

    expect(store.rejections).toEqual([])
    expect(removeRejection).toHaveBeenCalledWith('cmd-old')
  })

  it('[SYNC-G-401] retries a rejected change as a new mutation', async () => {
    vi.mocked(getRejections).mockResolvedValueOnce([
      {
        id: 'cmd-old',
        label: 'event',
        reason: 'Busy',
        method: 'PUT',
        path: '/api/events/1',
        body: { name: 'Again' },
        rejectedAt: 1,
      },
    ])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const store = useCommandQueueStore()
    await store.initialize()

    await store.retryRejection('cmd-old')

    expect(mockedApi.put).toHaveBeenCalledWith(
      '/api/events/1',
      { name: 'Again' },
      expect.anything()
    )
    expect(store.rejections).toEqual([])
  })

  it('retries a rejected change in the workspace it was made in', async () => {
    vi.mocked(getRejections).mockResolvedValueOnce([
      {
        id: 'cmd-old',
        label: 'event',
        reason: 'Busy',
        method: 'PUT',
        path: '/api/events/1',
        body: { name: 'Again' },
        workspaceId: 'ws-other',
        rejectedAt: 1,
      },
    ])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const store = useCommandQueueStore()
    await store.initialize()

    await store.retryRejection('cmd-old')

    expect(addCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceId: 'ws-other' })
    )
  })

  it('keeps a rejection whose retry this device could not store', async () => {
    vi.mocked(getRejections).mockResolvedValueOnce([
      {
        id: 'cmd-old',
        label: 'event',
        reason: 'Busy',
        method: 'PUT',
        path: '/api/events/1',
        body: { name: 'Again' },
        rejectedAt: 1,
      },
    ])
    vi.mocked(addCommand).mockRejectedValueOnce(new Error('QuotaExceededError'))
    const store = useCommandQueueStore()
    await store.initialize()

    await expect(store.retryRejection('cmd-old')).rejects.toThrow()

    expect(store.rejections.map((r) => r.id)).toEqual(['cmd-old'])
  })
})

// The queue's side of the transparency API (doc/sync/spec.md, 10xx)
describe('commandQueue store — observable state', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    vi.mocked(dbCount).mockReset().mockResolvedValue(0)
    mockedApi.put.mockReset()
    websocketMocks.state = 'disconnected'
    websocketMocks.followed = ['workspace:ws-1']
  })

  afterEach(() => {
    websocketMocks.followed = []
  })

  function queued(id: string) {
    return {
      id,
      method: 'PUT' as const,
      path: `/api/events/${id}`,
      body: {},
      createdAt: 1,
      protocolVersion: 3,
      optimistic: {
        kind: 'update' as const,
        objectType: 'event' as const,
        objectId: id,
        pendingId: `p-${id}`,
      },
    }
  }

  it('[SYNC-G-1008] follows a mutation from sent to confirmed', async () => {
    const store = useCommandQueueStore()
    let answer!: (value: unknown) => void
    mockedApi.put.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    )

    const request = store.enqueue('PUT', '/api/events/1', {})
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalled())
    const id = vi.mocked(addCommand).mock.calls.length
      ? await vi.mocked(addCommand).mock.results[0]!.value
      : undefined
    expect(store.mutationState(id)).toBe('sent')

    answer({ data: null, status: 200, syncScopes: ['workspace:ws-1'] })
    await request
    expect(store.mutationState(id)).toBe('sent')

    const mutationId = mockedApi.put.mock.calls[0]![2].syncMutation.mutationId
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [mutationId],
      reset: false,
    })
    expect(store.mutationState(id)).toBe('confirmed')
  })

  it('[SYNC-G-1008] tells a watcher each state of a mutation that touches several objects, as one', async () => {
    const store = useCommandQueueStore()
    mockedApi.post.mockResolvedValueOnce({
      data: null,
      status: 201,
      syncScopes: ['workspace:ws-1'],
    })
    vi.mocked(addCommand).mockResolvedValueOnce('cmd-watched')
    const seen: (string | undefined)[] = []
    const stop = watch(
      () => store.mutationState('cmd-watched'),
      (state) => seen.push(state),
      { flush: 'sync' }
    )

    await store.enqueue('POST', '/api/events/evt-1/chore-rosters', {}, [
      { kind: 'create', objectType: 'choreRoster', objectId: 'r-1' },
      { kind: 'create', objectType: 'chore', objectId: 'c-1' },
    ])
    const mutationId = mockedApi.post.mock.calls[0]![2].syncMutation.mutationId
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [mutationId],
      reset: false,
    })
    await nextTick()
    stop()

    expect(seen).toEqual(['queued', 'sent', 'confirmed'])
  })

  it('[SYNC-G-1008] reports a queued mutation as queued and a rejected one as rejected', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    await store.refreshPending()
    expect(store.mutationState('a')).toBe('queued')

    mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'No' })
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queued('a')])
    await store.processQueue()

    expect(store.mutationState('a')).toBe('rejected')
  })

  it('[SYNC-G-1003] lists pending work in words', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])

    await store.refreshPending()

    expect(store.pendingList).toEqual([
      expect.objectContaining({
        id: 'a',
        label: 'event',
        state: 'queued',
        stuck: false,
      }),
    ])
  })

  it('[SYNC-G-1003] lists a change made while the queue drains at once', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.put.mockImplementationOnce(() => new Promise(() => {}))
    void store.processQueue()
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledOnce())

    vi.mocked(getPendingCommands).mockResolvedValue([queued('a'), queued('b')])
    await expect(store.enqueue('PUT', '/api/events/b', {})).rejects.toThrow(
      CommandQueuedError
    )

    await vi.waitFor(() =>
      expect(store.pendingList.map((summary) => summary.id)).toEqual(['a', 'b'])
    )
  })

  it('[SYNC-G-1003] [SYNC-G-806] stops listing a command the drain sent while it sends the next', async () => {
    const store = useCommandQueueStore()
    websocketMocks.state = 'authenticated'
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a'), queued('b')])
    await store.refreshPending()
    mockedApi.put
      .mockResolvedValueOnce(okResponse(null))
      .mockImplementationOnce(() => new Promise(() => {}))

    void store.processQueue()
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledTimes(2))

    expect(store.pendingList.map((summary) => summary.id)).toEqual(['b'])
  })

  it('[SYNC-G-1003] [SYNC-G-806] lists a change as soon as it is stored', async () => {
    const store = useCommandQueueStore()
    vi.mocked(addCommand).mockResolvedValueOnce('c')
    vi.mocked(getPendingCommands).mockImplementation(
      () => new Promise(() => {})
    )
    mockedApi.put.mockImplementationOnce(() => new Promise(() => {}))
    let listed: string[] = []

    void store.enqueue('PUT', '/api/events/e', {}, undefined, {
      onStored: () => {
        listed = store.pendingList.map((summary) => summary.id)
      },
    })
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledOnce())

    expect(listed).toEqual(['c'])
    expect(store.pendingList.map((summary) => summary.id)).toEqual(['c'])
  })

  it('[SYNC-G-1003] [SYNC-G-806] lists nothing once the queue is deleted', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    await store.refreshPending()

    await store.reset()

    expect(store.pendingList).toEqual([])
  })

  it('[SYNC-G-1003] [SYNC-G-806] stops listing a command the server rejected', async () => {
    const store = useCommandQueueStore()
    websocketMocks.state = 'authenticated'
    vi.mocked(addCommand).mockResolvedValueOnce('r')
    vi.mocked(getPendingCommands).mockImplementation(async () => {
      if (vi.mocked(removeCommand).mock.calls.length > 0) {
        return []
      } else {
        return [queued('r')]
      }
    })
    mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'No' })

    await expect(store.enqueue('PUT', '/api/events/e', {})).rejects.toEqual({
      status: 422,
      message: 'No',
    })

    expect(store.pendingList).toEqual([])
  })

  it('[SYNC-G-1104] lists a sent command with its number', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([
      { ...queued('a'), clientId: 'client-1', mutationId: 3 },
    ])

    await store.refreshPending()

    expect(store.pendingList[0]).toMatchObject({ id: 'a', mutationId: 3 })
  })

  it('[SYNC-G-1104] keeps the number of a command the server rejects', async () => {
    const store = useCommandQueueStore()
    websocketMocks.state = 'authenticated'
    mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'No' })
    vi.mocked(getPendingCommands).mockResolvedValue([
      { ...queued('a'), clientId: 'client-1', mutationId: 3 },
    ])

    await store.processQueue()

    expect(store.rejections).toEqual([
      expect.objectContaining({ id: 'a', mutationId: 3 }),
    ])
  })

  it('[SYNC-G-110] marks a command stuck after repeated temporary failures, and keeps it', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    mockedApi.put.mockRejectedValue({ status: 503, message: 'Unavailable' })
    websocketMocks.state = 'authenticated'

    for (let i = 0; i < 5; i++) await store.processQueue()

    expect(store.pendingList[0]).toMatchObject({
      id: 'a',
      stuck: true,
      attempts: 5,
    })
    expect(removeCommand).not.toHaveBeenCalled()
  })

  it('[SYNC-G-110] marks a command stuck once it has failed for two minutes, however few the attempts', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    mockedApi.put.mockRejectedValue({ status: 503, message: 'Unavailable' })
    websocketMocks.state = 'authenticated'

    await store.processQueue()
    vi.setSystemTime(1_000_000 + 2 * 60 * 1000 - 1)
    await store.processQueue()
    expect(store.pendingList[0]).toMatchObject({ stuck: false, attempts: 2 })

    vi.setSystemTime(1_000_000 + 2 * 60 * 1000)
    await store.refreshPending()
    expect(store.pendingList[0]).toMatchObject({ stuck: true, attempts: 2 })
    vi.useRealTimers()
  })

  // Offline every send fails; that is being offline, which the status
  // already says, not a change that can't get through
  it('[SYNC-G-110] does not count failures while offline', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    mockedApi.put.mockRejectedValue(new TypeError('Failed to fetch'))
    websocketMocks.state = 'disconnected'

    for (let i = 0; i < 5; i++) await store.processQueue()

    expect(store.pendingList[0]).toMatchObject({ stuck: false, attempts: 0 })
  })

  // The socket can outlive going offline for a while
  it('[SYNC-G-110] does not count failures while the browser is offline', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a')])
    mockedApi.put.mockRejectedValue(new TypeError('Failed to fetch'))
    websocketMocks.state = 'authenticated'
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    for (let i = 0; i < 5; i++) await store.processQueue()

    expect(store.pendingList[0]).toMatchObject({ stuck: false, attempts: 0 })
    onLine.mockRestore()
  })

  it('[SYNC-G-1011] measures progress against the work there was when the flush started', async () => {
    const store = useCommandQueueStore()
    const seen: (string | null)[] = []
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a'),
      queued('b'),
    ])
    mockedApi.put.mockImplementation(async () => {
      seen.push(
        store.progress ? `${store.progress.done}/${store.progress.total}` : null
      )
      return okResponse(null)
    })

    await store.processQueue()

    expect(seen).toEqual(['0/2', '1/2'])
    expect(store.progress).toBeNull()
  })

  it('[SYNC-G-1011] measures work that arrives during a flush separately', async () => {
    const store = useCommandQueueStore()
    const seen: string[] = []
    vi.mocked(getPendingCommands)
      .mockResolvedValueOnce([queued('a'), queued('b')])
      .mockResolvedValueOnce([queued('c')])
      .mockResolvedValue([])
    mockedApi.put.mockImplementation(async (path: string) => {
      seen.push(`${path}: ${store.progress?.done}/${store.progress?.total}`)
      if (path === '/api/events/a') void store.processQueue()
      return okResponse(null)
    })

    await store.processQueue()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))

    expect(seen).toEqual([
      '/api/events/a: 0/2',
      '/api/events/b: 1/2',
      '/api/events/c: 0/1',
    ])
    expect(store.progress).toBeNull()
  })
})

// OQ-7: one tab sends; the others queue and hear back (SYNC-G-901)
describe('commandQueue store — several tabs', () => {
  let sender = true
  let posted: TabMessage[] = []
  let deliver: (message: TabMessage) => void = () => {}
  let becomeSender: () => void = () => {}

  beforeEach(() => {
    websocketMocks.followed = ['workspace:ws-1']
    vi.useRealTimers()
    sender = true
    posted = []
    const fake: TabCoordinator = {
      isSender: () => sender,
      post: (message) => posted.push(message),
      onMessage: (listener) => (deliver = listener),
      onBecomeSender: (listener) => (becomeSender = listener),
    }
    setTabCoordinatorForTests(fake)
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    mockedApi.put.mockReset()
    websocketMocks.state = 'disconnected'
  })

  afterEach(() => {
    setTabCoordinatorForTests(null)
    websocketMocks.followed = []
  })

  it('[SYNC-G-901] queues in a tab that is not the sender, and tells the sender', async () => {
    sender = false
    const store = useCommandQueueStore()

    await expect(store.enqueue('PUT', '/api/events/1', {})).rejects.toThrow(
      CommandQueuedError
    )

    expect(mockedApi.put).not.toHaveBeenCalled()
    expect(posted).toContainEqual({ type: 'enqueued' })
  })

  const queuedPut = {
    id: 'cmd-x',
    method: 'PUT' as const,
    path: '/api/events/1',
    body: {},
    createdAt: 1,
    protocolVersion: 3,
  }

  it('[SYNC-G-901] drains on becoming the sender', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queuedPut])
    mockedApi.put.mockResolvedValue(okResponse(null))

    becomeSender()

    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalled())
    vi.mocked(getPendingCommands).mockResolvedValue([])
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
  })

  it('[SYNC-G-901] leaves what another tab queued to the sender', async () => {
    sender = false
    useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queuedPut])

    deliver({ type: 'enqueued' })
    await new Promise((resolve) => setTimeout(resolve, 10))

    // Echoing it back would bounce it between the tabs that don't send
    expect(posted).toEqual([])
  })

  it('[SYNC-G-901] reloads what is pending when the sender says the queue changed', async () => {
    const store = useCommandQueueStore()
    const rejection = {
      id: 'r-1',
      method: 'PUT' as const,
      path: '/api/events/1',
      label: null,
      reason: 'Invalid',
      rejectedAt: 1,
    }
    vi.mocked(dbCount).mockResolvedValueOnce(3)
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedPut])
    vi.mocked(getRejections).mockResolvedValueOnce([rejection])

    deliver({ type: 'changed' })

    await vi.waitFor(() => expect(store.pendingCount).toBe(3))
    await vi.waitFor(() => expect(store.pendingList).toHaveLength(1))
    await vi.waitFor(() => expect(store.rejections).toEqual([rejection]))
  })

  it('[SYNC-G-901] keeps what a confirmed command created when the sender reports it, and ends its overlay', () => {
    useCommandQueueStore()
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    pool.importObjects([makeEvent({ name: 'Original' })], { scope })
    pool.set(makeEvent({ id: 'temp-1' }), { isTemp: true, scope })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Mine' })

    deliver({
      type: 'outcome',
      outcome: 'confirmed',
      optimistic: [
        { kind: 'create', objectType: 'event', objectId: 'temp-1' },
        { kind: 'update', objectType: 'event', objectId: 'evt-1', pendingId },
      ],
    })

    expect(pool.get('event', 'temp-1')).toBeDefined()
    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })

  // As a response to an event someone else had responded to for this user
  describe('[SYNC-G-304] when the server kept another object than the one created here', () => {
    const scope = Scope.workspace('ws-1')
    const created: OptimisticRef = {
      kind: 'create',
      objectType: 'event',
      objectId: 'temp-1',
    }

    function includes(...confirmedMutations: number[]): void {
      emitSyncApplied({
        scope: Scope.workspace('ws-1'),
        confirmedMutations,
        reset: false,
      })
    }

    function hearConfirmed(
      optimistic: OptimisticRef,
      mutationId: number
    ): void {
      deliver({ type: 'outcome', outcome: 'confirmed', optimistic, mutationId })
    }

    beforeEach(() => {
      useCommandQueueStore()
      useObjectPoolStore().set(makeEvent({ id: 'temp-1' }), {
        isTemp: true,
        scope,
      })
    })

    it('drops that one once the sender says it was sent, after the sync message', () => {
      includes(3)
      expect(useObjectPoolStore().get('event', 'temp-1')).toBeDefined()

      hearConfirmed(created, 3)

      expect(useObjectPoolStore().get('event', 'temp-1')).toBeUndefined()
    })

    it('drops it at the sync message when the sender said so before', () => {
      hearConfirmed(created, 3)
      expect(useObjectPoolStore().get('event', 'temp-1')).toBeDefined()

      // As the websocket store does with a sync message
      useObjectPoolStore().forgetProcessedCreates(scope, 3)

      expect(useObjectPoolStore().get('event', 'temp-1')).toBeUndefined()
    })
  })

  it('[SYNC-G-901] tells other tabs that a held deletion was taken back', async () => {
    const optimistic: OptimisticRef = {
      kind: 'destroy',
      removed: [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }],
    }
    vi.mocked(getCommand).mockResolvedValueOnce({
      id: 'held',
      method: 'DELETE',
      path: '/api/events/evt-1',
      createdAt: 1,
      protocolVersion: 3,
      notBefore: Date.now() + 5_000,
      optimistic,
    })

    await useCommandQueueStore().cancelHeld('held')

    expect(posted).toContainEqual({
      type: 'outcome',
      outcome: 'rejected',
      optimistic,
    })
  })

  it("[SYNC-G-901] no longer hides what another tab's confirmed delete removed", () => {
    useCommandQueueStore()
    const pool = useObjectPoolStore()
    deleteHere(makeEvent())

    deliver({
      type: 'outcome',
      outcome: 'confirmed',
      optimistic: {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [] }],
      },
    })

    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it("[SYNC-G-901] waits for this tab's own sync message before showing what a deletion left", () => {
    websocketMocks.followed = ['workspace:ws-1']
    websocketMocks.state = 'authenticated'
    useCommandQueueStore()
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    deleteHere(makeEvent())
    pool.importObjects([makeEvent({ updatedAt: '2027-01-01T00:00:00.000Z' })], {
      scope,
    })

    deliver({
      type: 'outcome',
      outcome: 'confirmed',
      optimistic: {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      },
    })
    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(websocketMocks.pullScope).toHaveBeenCalledWith('workspace:ws-1')

    emitSyncApplied({
      scope: Scope.personal(),
      confirmedMutations: [],
      reset: false,
    })
    expect(pool.get('event', 'evt-1')).toBeUndefined()
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [],
      reset: false,
    })
    expect(pool.get('event', 'evt-1')).toBeDefined()
  })

  it('[SYNC-G-901] undoes a refused deletion that it was about to show again', async () => {
    vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    const optimistic: OptimisticRef = {
      kind: 'destroy',
      removed: [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }],
    }
    vi.mocked(getPendingCommandsIn).mockImplementationOnce(async () => {
      deliver({ type: 'outcome', outcome: 'rejected', optimistic })
      return [{ ...queuedPut, optimistic }]
    })

    await store.showWaiting('ws-1')
    vi.mocked(activeScope.activeScopeId).mockRestore()

    expect(pool.get('event', 'evt-1')).toBeDefined()
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-303] leaves away what the server deleted when it hears of the refusal while it reads the queue', async () => {
    vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    const optimistic: OptimisticRef = {
      kind: 'destroy',
      removed: [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }],
    }
    deleteHere(makeEvent())
    pool.cascadeRemove('event', 'evt-1')
    vi.mocked(getPendingCommandsIn).mockImplementationOnce(async () => {
      deliver({ type: 'outcome', outcome: 'rejected', optimistic })
      return []
    })

    await store.showWaiting('ws-1')
    vi.mocked(activeScope.activeScopeId).mockRestore()

    expect(pool.get('event', 'evt-1')).toBeUndefined()
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-901] applies what it hears after a while, also when the queue cannot be read', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    deleteHere(makeEvent())
    vi.mocked(getPendingCommandsIn).mockReturnValueOnce(new Promise(() => {}))

    void store.showWaiting('ws-1')
    deliver({
      type: 'outcome',
      outcome: 'rejected',
      optimistic: {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }],
      },
    })
    await vi.advanceTimersByTimeAsync(5_000)

    expect(pool.get('event', 'evt-1')).toBeDefined()
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it('[SYNC-G-901] applies what it heard again once a slow read of the queue is shown', async () => {
    vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    deleteHere(makeEvent())
    deleteHere(makeEvent({ id: 'evt-2' }))
    const first: OptimisticRef = {
      kind: 'destroy',
      removed: [{ object: makeEvent(), scopes: [scope] }],
    }
    const second: OptimisticRef = {
      kind: 'destroy',
      removed: [{ object: makeEvent({ id: 'evt-2' }), scopes: [scope] }],
    }
    vi.mocked(getPendingCommandsIn).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 7_000))
      return [
        { ...queuedPut, optimistic: first },
        { ...queuedPut, id: 'cmd-y', optimistic: second },
      ]
    })

    const shown = store.showWaiting('ws-1')
    deliver({ type: 'outcome', outcome: 'rejected', optimistic: first })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(pool.get('event', 'evt-1')).toBeDefined()
    deliver({ type: 'outcome', outcome: 'rejected', optimistic: second })
    await vi.advanceTimersByTimeAsync(1_000)
    await shown
    vi.mocked(activeScope.activeScopeId).mockRestore()

    expect(pool.getAll('event').map(({ id }) => id)).toEqual(['evt-1', 'evt-2'])
    expect(pool.hasUnconfirmedWork()).toBe(false)
  })

  it("[SYNC-G-901] lets the server bring back what another tab's rejected delete removed", () => {
    useCommandQueueStore()
    const pool = useObjectPoolStore()
    const scope = Scope.workspace('ws-1')
    deleteHere(makeEvent())

    deliver({
      type: 'outcome',
      outcome: 'rejected',
      optimistic: {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      },
    })
    pool.importObjects(
      [makeEvent({ name: 'Newer', updatedAt: '2026-02-01T00:00:00.000Z' })],
      { scope }
    )

    expect(pool.get('event', 'evt-1')?.name).toBe('Newer')
  })

  it("[SYNC-G-901] doesn't take in what another tab's rejected delete removed from a workspace this one doesn't show", () => {
    useCommandQueueStore()

    deliver({
      type: 'outcome',
      outcome: 'rejected',
      optimistic: {
        kind: 'destroy',
        removed: [
          { object: makeEvent(), scopes: [Scope.workspace('ws-other')] },
        ],
      },
    })

    expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
  })

  describe('while this tab starts', () => {
    const scope = Scope.workspace('ws-1')

    function outcome(
      outcome: 'confirmed' | 'rejected',
      optimistic: OptimisticRef
    ): void {
      deliver({ type: 'outcome', outcome, optimistic })
    }

    beforeEach(() => {
      vi.spyOn(activeScope, 'activeScopeId').mockReturnValue('ws-1')
      useCommandQueueStore().beginStart()
    })

    afterEach(() => {
      vi.mocked(activeScope.activeScopeId).mockRestore()
    })

    it("[SYNC-G-901] shows what another tab's refused delete hid", async () => {
      deleteHere(makeEvent())
      outcome('rejected', {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
        cached: true,
      })

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeDefined()
    })

    it('[SYNC-G-807] sends nothing before it has read the queue', async () => {
      const older = { ...queuedPut, protocolVersion: 2 }
      vi.mocked(getPendingCommands).mockResolvedValue([older])

      becomeSender()
      deliver({ type: 'enqueued' })
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(mockedApi.put).not.toHaveBeenCalled()

      await useCommandQueueStore().initialize()

      expect(addRejection).toHaveBeenCalledOnce()
      expect(mockedApi.put).not.toHaveBeenCalled()
    })

    it('[SYNC-G-807] shows a change made while it reports one of an old version', async () => {
      const store = useCommandQueueStore()
      const older = { ...queuedPut, id: 'old', protocolVersion: 2 }
      vi.mocked(getPendingCommands).mockResolvedValueOnce([older])
      vi.mocked(addRejection).mockImplementationOnce(async () => {
        vi.mocked(getPendingCommands).mockResolvedValue([queuedPut])
        await store.enqueue('PUT', '/api/events/1', {}).catch(() => {})
      })
      mockedApi.put.mockReturnValue(new Promise(() => {}))

      await store.initialize()

      expect(store.pendingCount).toBe(1)
      expect(store.pendingList.map(({ id }) => id)).toEqual([queuedPut.id])
      expect(store.rejections.map(({ id }) => id)).toEqual(['old'])
    })

    it('[SYNC-G-106] stops when the session ends while it reports those of an old version', async () => {
      const store = useCommandQueueStore()
      const older = { ...queuedPut, id: 'old', protocolVersion: 2 }
      vi.mocked(getPendingCommands)
        .mockResolvedValueOnce([older, { ...older, id: 'old-2' }, queuedPut])
        .mockResolvedValueOnce([queuedPut])
      vi.mocked(addRejection).mockImplementationOnce(async () => {
        countSessionEnd()
      })

      await store.initialize()

      expect(addRejection).toHaveBeenCalledOnce()
      expect(store.pendingCount).toBe(0)
      expect(store.pendingList).toEqual([])
    })

    it('[SYNC-G-401] sends a change made before it has read the queue after the older ones', async () => {
      const store = useCommandQueueStore()
      mockedApi.put.mockResolvedValue(okResponse(null))

      await expect(store.enqueue('PUT', '/api/events/2', {})).rejects.toThrow(
        CommandQueuedError
      )
      expect(mockedApi.put).not.toHaveBeenCalled()

      vi.mocked(getPendingCommands)
        .mockResolvedValueOnce([queuedPut])
        .mockResolvedValueOnce([
          queuedPut,
          { ...queuedPut, id: 'cmd-y', path: '/api/events/2' },
        ])
      await store.initialize()

      await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledTimes(2))
      expect(mockedApi.put.mock.calls.map(([path]) => path)).toEqual([
        '/api/events/1',
        '/api/events/2',
      ])
    })

    it('[SYNC-G-101] sends a change made while it was reading the queue', async () => {
      const store = useCommandQueueStore()
      mockedApi.put.mockResolvedValue(okResponse(null))
      vi.mocked(getPendingCommands)
        .mockImplementationOnce(async () => {
          await store.enqueue('PUT', '/api/events/1', {}).catch(() => {})
          return []
        })
        .mockResolvedValue([queuedPut])

      await store.initialize()

      await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledOnce())
    })

    it('[SYNC-G-901] still sends for the other tabs once its own session ended', async () => {
      countSessionEnd()
      vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedPut])
      mockedApi.put.mockResolvedValue(okResponse(null))

      deliver({ type: 'enqueued' })

      await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledOnce())
    })

    it("[SYNC-G-401] sends the older changes first when it couldn't read the queue", async () => {
      const store = useCommandQueueStore()
      mockedApi.put.mockResolvedValue(okResponse(null))
      vi.spyOn(console, 'error').mockImplementationOnce(() => {})
      vi.mocked(getRejections).mockRejectedValueOnce(new Error('Broken'))
      vi.mocked(getPendingCommands).mockResolvedValueOnce([queuedPut])

      await store.initialize()

      await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledOnce())
    })

    it("[SYNC-G-807] reports a change of an old version also when it couldn't read the queue", async () => {
      const store = useCommandQueueStore()
      vi.spyOn(console, 'error').mockImplementationOnce(() => {})
      vi.mocked(getRejections).mockRejectedValueOnce(new Error('Broken'))
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        { ...queuedPut, protocolVersion: 2 },
      ])

      await store.initialize()

      await vi.waitFor(() => expect(addRejection).toHaveBeenCalledOnce())
      expect(mockedApi.put).not.toHaveBeenCalled()
    })

    it('[SYNC-G-106] sends everything before signing out, once it has read the queue', async () => {
      const store = useCommandQueueStore()
      const held = { ...queuedPut, notBefore: Date.now() + 60_000 }
      vi.mocked(getPendingCommands).mockResolvedValue([held])
      mockedApi.put.mockResolvedValue(okResponse(null))

      const sending = store.sendEverythingNow()
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(mockedApi.put).not.toHaveBeenCalled()
      await store.initialize()
      await sending

      expect(mockedApi.put).toHaveBeenCalledOnce()
    })

    it('[SYNC-G-106] lets the user sign out when the start never ends', async () => {
      vi.useFakeTimers()
      let done = false
      const sending = useCommandQueueStore().sendEverythingNow()
      void sending.then(() => (done = true))

      await vi.advanceTimersByTimeAsync(11_000)
      vi.useRealTimers()

      expect(done).toBe(true)
    })

    it('[SYNC-G-601] shows what the cache has of a deletion that is no longer queued', async () => {
      deleteHere(makeEvent())

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeDefined()
    })

    it('[SYNC-G-807] hides what an older build took out of the cache, and brings it back when that is refused', async () => {
      const optimistic: OptimisticRef = {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      }
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        { ...queuedPut, optimistic },
      ])
      sender = false

      await useCommandQueueStore().initialize()
      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
      outcome('rejected', optimistic)

      expect(useObjectPoolStore().get('event', 'evt-1')).toEqual(makeEvent())
    })

    it('[SYNC-G-901] ends what the queue still held when it was refused', async () => {
      const optimistic = createRef(makeEvent(), [scope])
      vi.mocked(getPendingCommands).mockImplementationOnce(async () => {
        outcome('rejected', optimistic)
        return [{ ...queuedPut, optimistic }]
      })
      sender = false

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
      expect(useObjectPoolStore().hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-901] stops hiding what the queue still held when it was confirmed', async () => {
      const optimistic: OptimisticRef = {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      }
      vi.mocked(getPendingCommands).mockImplementationOnce(async () => {
        outcome('confirmed', optimistic)
        return [{ ...queuedPut, optimistic }]
      })
      sender = false

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
      expect(useObjectPoolStore().hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-106] shows nothing of what it heard in an earlier session', async () => {
      outcome('rejected', {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      })
      countSessionEnd()

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
    })

    it('[SYNC-G-106] shows nothing of it when the session ends meanwhile', async () => {
      outcome('rejected', {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      })
      vi.mocked(getPendingCommands).mockImplementationOnce(async () => {
        countSessionEnd()
        return []
      })

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
    })

    it('[SYNC-G-106] shows nothing of it to the next user', async () => {
      outcome('rejected', {
        kind: 'destroy',
        removed: [{ object: makeEvent(), scopes: [scope] }],
      })
      useCommandQueueStore().$reset()

      await useCommandQueueStore().initialize()

      expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
    })
  })

  it('[SYNC-G-901] leaves draining to the sender tab', async () => {
    sender = false
    vi.mocked(getPendingCommands).mockResolvedValue([
      {
        id: 'cmd-x',
        method: 'PUT',
        path: '/api/events/1',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])

    await useCommandQueueStore().processQueue()

    expect(mockedApi.put).not.toHaveBeenCalled()
    expect(posted).toEqual([{ type: 'enqueued' }])
  })

  it('[SYNC-G-901] tells the other tabs when a replayed command is rejected, and that the queue changed', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'cmd-x',
        method: 'PUT',
        path: '/api/events/1',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])
    mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'Invalid' })

    await useCommandQueueStore().processQueue()

    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'outcome',
        outcome: 'rejected',
      })
    )
    expect(posted).toContainEqual({ type: 'changed' })
  })

  it('[SYNC-G-901] tells the other tabs when a rejection is put away', async () => {
    const store = useCommandQueueStore()

    await store.acknowledgeRejection('cmd-x')

    expect(posted).toContainEqual({ type: 'changed' })
  })

  it('[SYNC-G-901] tells the other tabs when a sync message confirms a change', async () => {
    websocketMocks.state = 'authenticated'
    websocketMocks.followed = ['workspace:ws-1']
    const store = useCommandQueueStore()
    vi.mocked(assignMutationId).mockResolvedValueOnce({
      clientId: 'client-1',
      mutationId: 1,
    })
    mockedApi.put.mockResolvedValueOnce({
      data: null,
      status: 200,
      syncScopes: ['workspace:ws-1'],
    })
    await store.enqueue('PUT', '/api/events/1', {})
    expect(posted).not.toContainEqual(
      expect.objectContaining({ type: 'outcome' })
    )

    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [1],
      reset: false,
    })

    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'outcome',
        outcome: 'confirmed',
        mutationId: 1,
      })
    )
  })

  it('[SYNC-G-901] tells the sender about a held command, and only from another tab', async () => {
    const store = useCommandQueueStore()

    await store.hold('DELETE', '/api/events/1', 5_000)
    expect(posted).not.toContainEqual({ type: 'enqueued' })

    sender = false
    await store.hold('DELETE', '/api/events/2', 5_000)
    expect(posted).toContainEqual({ type: 'enqueued' })
  })

  it('[SYNC-G-901] sends what another tab queued', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([
      {
        id: 'cmd-x',
        method: 'PUT',
        path: '/api/events/1',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])
    mockedApi.put.mockResolvedValue(okResponse(null))

    deliver({ type: 'enqueued' })

    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalled())
    vi.mocked(getPendingCommands).mockResolvedValue([])
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
  })

  it('[SYNC-G-901] tells the other tabs how a command ended', async () => {
    const store = useCommandQueueStore()
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await store.enqueue('PUT', '/api/events/1', {})

    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'outcome', outcome: 'confirmed' })
    )
  })

  it("[SYNC-G-901] ends this tab's overlay when the sender reports the outcome", () => {
    useCommandQueueStore()
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Original' })], {
      scope: Scope.workspace('ws-1'),
    })
    const pendingId = pool.addPending('event', 'evt-1', { name: 'Mine' })

    deliver({
      type: 'outcome',
      outcome: 'rejected',
      optimistic: {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId,
      },
    })

    expect(pool.hasPending('event', 'evt-1')).toBe(false)
  })
})

describe('commandQueue store — base values', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    mockedApi.put.mockReset()
  })

  it('[SYNC-G-504] sends the values the user saw, so the server can spot an overwrite', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/events/evt-1',
      { name: 'New' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base: { name: 'Old' },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase).toEqual({
      objectType: 'event',
      objectId: 'evt-1',
      values: { name: 'Old' },
    })
  })

  it('[SYNC-G-114] sends a value the user saw as it is, up to the digest cut-off', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    // With its quotes, each %22 once encoded, exactly at the cut-off
    const longest = 'a'.repeat(122)

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/events/evt-1',
      { description: 'New' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base: { description: longest },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase.values).toEqual({
      description: longest,
    })
  })

  it('[SYNC-G-114] sends a short value as its digest when it is long once encoded', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const accented = 'é'.repeat(30)

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/events/evt-1',
      { description: 'New' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base: { description: accented },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase.values).toEqual({
      description: { sha256: await sha256Hex(accented) },
    })
  })

  // Far more fields than any type has, each at its longest once encoded:
  // just under the cut-off, or over it and sent as a digest
  it('[SYNC-G-114] keeps the base of any edit well inside the 8 KB header line', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const base: Record<string, unknown> = {}
    for (let n = 0; n < 50; n++) {
      const field = `aFieldWithALongName${String(n).padStart(2, '0')}`
      if (n % 2 === 0) {
        base[field] = 'a'.repeat(122)
      } else {
        base[field] = '😀'.repeat(255)
      }
    }

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/events/evt-1',
      { name: 'New' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base,
      }
    )

    const syncBase = mockedApi.put.mock.calls[0]![2].syncBase
    const header = encodeURIComponent(JSON.stringify(syncBase))
    expect(header.length).toBeLessThan(8 * 1024 - 512)
  })

  it('[SYNC-G-114] sends a short list the user saw as it is', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const ids = ['id-1', 'id-2']

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/expenses/exp-1',
      { participantIds: [] },
      {
        kind: 'update',
        objectType: 'expense',
        objectId: 'exp-1',
        pendingId: 'p-1',
        base: { participantIds: ids },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase.values).toEqual({
      participantIds: ids,
    })
  })

  it('[SYNC-G-114] sends a field the user saw unset', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/events/evt-1',
      { description: 'New' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base: { name: 'Old', description: undefined },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase.values).toEqual({
      name: 'Old',
    })
  })

  it('[SYNC-G-114] sends a long list the user saw as the digest of its JSON', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const ids = Array.from({ length: 300 }, () => crypto.randomUUID())

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/expenses/exp-1',
      { participantIds: [] },
      {
        kind: 'update',
        objectType: 'expense',
        objectId: 'exp-1',
        pendingId: 'p-1',
        base: { participantIds: ids },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase.values).toEqual({
      participantIds: { sha256: await sha256Hex(JSON.stringify(ids)) },
    })
  })

  // The base travels in a header, whose line the server caps at 8 KB
  it('[SYNC-G-114] sends a long value the user saw as its digest', async () => {
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const long = 'é'.repeat(3000)

    await useCommandQueueStore().enqueue(
      'PUT',
      '/api/events/evt-1',
      { description: 'New' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base: { name: 'Old', description: long },
      }
    )

    expect(mockedApi.put.mock.calls[0]![2].syncBase.values).toEqual({
      name: 'Old',
      description: { sha256: await sha256Hex(long) },
    })
  })
})

async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  )
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

describe('commandQueue store — health reports', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    mockedApi.put.mockReset()
    localStorage.clear()
  })

  // Some tests set the clock
  afterEach(() => vi.mocked(Date.now).mockRestore?.())

  const waiting = (id: string, createdAt: number) => ({
    id,
    method: 'PUT' as const,
    path: `/api/events/${id}`,
    body: {},
    createdAt,
    protocolVersion: 3,
  })

  it('[SYNC-G-1102] reports a rejection, without its content', async () => {
    mockedApi.put.mockRejectedValueOnce({ status: 422, message: 'My secret' })

    await useCommandQueueStore()
      .enqueue(
        'PUT',
        '/api/events/1',
        { name: 'x' },
        {
          kind: 'update',
          objectType: 'event',
          objectId: '1',
          pendingId: 'p',
        }
      )
      .catch(() => {})

    expect(reporter.reportSyncEvent).toHaveBeenCalledWith('rejection', {
      status: 422,
      method: 'PUT',
      objectType: 'event',
    })
  })

  it('[SYNC-G-1102] reports a command once it is stuck', async () => {
    vi.mocked(getPendingCommands).mockResolvedValue([
      {
        id: 'a',
        method: 'PUT',
        path: '/api/events/a',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])
    mockedApi.put.mockRejectedValue({ status: 503, message: 'Unavailable' })
    websocketMocks.state = 'authenticated'
    const store = useCommandQueueStore()

    for (let i = 0; i < 6; i++) await store.processQueue()

    expect(
      reporter.reportSyncEvent.mock.calls.filter(([kind]) => kind === 'stuck')
    ).toEqual([['stuck', { attempts: 5 }]])
  })

  it('[SYNC-G-1101] reports how long a flush took', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      {
        id: 'a',
        method: 'PUT',
        path: '/api/events/a',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])
    mockedApi.put.mockResolvedValue(okResponse(null))

    await useCommandQueueStore().processQueue()

    expect(reporter.reportSyncEvent).toHaveBeenCalledWith(
      'replay',
      expect.objectContaining({ count: 1, ms: expect.any(Number) })
    )
  })

  it('[SYNC-G-1101] reports how many changes wait, and how long the oldest has', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(100_000)
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      waiting('a', 40_000),
      waiting('b', 90_000),
    ])

    await useCommandQueueStore().reportBacklog()

    expect(reporter.reportSyncEvent).toHaveBeenCalledWith('queue', {
      count: 2,
      ms: 60_000,
    })
  })

  describe('with several tabs, which share the queue', () => {
    const start = Date.parse('2026-12-01T12:00:00Z')

    beforeEach(() => {
      vi.mocked(getPendingCommands).mockResolvedValue([waiting('a', start)])
    })

    async function reportFromTabAt(seconds: number): Promise<void> {
      setActivePinia(createPinia())
      vi.spyOn(Date, 'now').mockReturnValue(start + seconds * 1000)
      await useCommandQueueStore().reportBacklog()
    }

    it('[SYNC-G-1101] reports what waits once a minute, not once per tab', async () => {
      await reportFromTabAt(0)
      await reportFromTabAt(20)
      await reportFromTabAt(40)
      expect(reporter.reportSyncEvent).toHaveBeenCalledTimes(1)

      // A tab's own next turn can come a little early
      await reportFromTabAt(59.9)
      expect(reporter.reportSyncEvent).toHaveBeenCalledTimes(2)
    })

    it('[SYNC-G-1101] goes on reporting when the clock is set back', async () => {
      await reportFromTabAt(0)
      await reportFromTabAt(-3600)

      expect(reporter.reportSyncEvent).toHaveBeenCalledTimes(2)
      expect(reporter.reportSyncEvent).toHaveBeenLastCalledWith('queue', {
        count: 1,
        ms: 0,
      })
    })
  })

  it('reports no backlog when nothing waits', async () => {
    await useCommandQueueStore().reportBacklog()

    expect(reporter.reportSyncEvent).not.toHaveBeenCalled()
  })
})

// SYNC-G-508: a change whose success depends on a rule across objects (the
// last spot) is shown as not certain until confirmed
describe('commandQueue store — contested changes', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
  })

  it('[SYNC-G-508] stores a contested change as such and lists it so', async () => {
    const store = useCommandQueueStore()
    store.pendingCount = 1
    vi.mocked(getPendingCommands).mockResolvedValue([
      {
        id: 'cmd-claim',
        method: 'POST',
        path: '/api/claims',
        createdAt: 1,
        protocolVersion: 3,
        contested: true,
        optimistic: {
          kind: 'create',
          objectType: 'choreAssignment',
          objectId: 'ca-1',
        },
      },
    ])

    await store.refreshPending()

    expect(store.pendingList[0]).toMatchObject({
      contested: true,
      objectType: 'choreAssignment',
      objectId: 'ca-1',
    })
  })

  it('[SYNC-G-508] records the flag when the change is queued', async () => {
    websocketMocks.state = 'disconnected'
    mockedApi.post.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await useCommandQueueStore()
      .enqueue('POST', '/api/claims', {}, undefined, { contested: true })
      .catch(() => {})

    expect(addCommand).toHaveBeenCalledWith(
      expect.objectContaining({ contested: true })
    )
  })
})

// How a drain sends what is queued, and what it leaves behind
describe('commandQueue store — draining', () => {
  it('starts with nothing listed as pending', () => {
    setActivePinia(createPinia())

    expect(useCommandQueueStore().pendingList).toEqual([])
  })

  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    vi.mocked(dbCount).mockReset().mockResolvedValue(0)
    mockedApi.put.mockReset()
    websocketMocks.state = 'authenticated'
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function queued(id: string, overrides: Record<string, unknown> = {}) {
    return {
      id,
      method: 'PUT' as const,
      path: `/api/events/${id}`,
      body: {},
      createdAt: 1,
      protocolVersion: 3,
      ...overrides,
    }
  }

  function syncMutationOf(call: number) {
    return mockedApi.put.mock.calls[call]![2].syncMutation
  }

  it.each([
    ['applied', okResponse(null)],
    ['rejected', { status: 422, message: 'Invalid' }],
  ])(
    'acknowledges a replayed command the server %s on the next request',
    async (_outcome, answer) => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        queued('a'),
        queued('b'),
      ])
      if ('data' in answer) {
        mockedApi.put.mockResolvedValueOnce(answer)
      } else {
        mockedApi.put.mockRejectedValueOnce(answer)
      }
      mockedApi.put.mockResolvedValueOnce(okResponse(null))

      await useCommandQueueStore().processQueue()

      expect(syncMutationOf(1).ackedMutationId).toBe(
        syncMutationOf(0).mutationId
      )
    }
  )

  it('acknowledges a rejected direct request on the next one', async () => {
    const store = useCommandQueueStore()
    mockedApi.put
      .mockRejectedValueOnce({ status: 422, message: 'Invalid' })
      .mockResolvedValueOnce(okResponse(null))

    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toEqual({
      status: 422,
      message: 'Invalid',
    })
    await store.enqueue('PUT', '/api/events/b', {})

    const rejectedId = await vi.mocked(addCommand).mock.results[0]!.value
    expect(syncMutationOf(1).ackedMutationId).toBe(syncMutationOf(0).mutationId)
    expect(store.mutationState(rejectedId)).toBe('rejected')
  })

  it('[SYNC-G-101] keeps a change it could not number', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = useCommandQueueStore()
    vi.mocked(assignMutationId).mockRejectedValueOnce(new Error('No disk'))

    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
      CommandQueuedError
    )

    expect(removeCommand).not.toHaveBeenCalled()
    expect(store.rejections).toEqual([])
  })

  it('[SYNC-G-303] lets the server bring back an object whose direct delete it rejected', async () => {
    const pool = useObjectPoolStore()
    const removed = [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }]
    mockedApi.delete.mockRejectedValueOnce({ status: 403, message: 'No' })

    await expect(
      useCommandQueueStore().enqueue('DELETE', '/api/events/evt-1', undefined, {
        kind: 'destroy',
        removed,
      })
    ).rejects.toBeDefined()
    pool.importObjects(
      [makeEvent({ name: 'Newer', updatedAt: '2026-02-01T00:00:00.000Z' })],
      { scope: Scope.workspace('ws-1') }
    )

    expect(pool.get('event', 'evt-1')?.name).toBe('Newer')
  })

  it('[SYNC-G-110] counts a failed direct request as an attempt', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    mockedApi.put.mockRejectedValueOnce({ status: 503, message: 'Unavailable' })

    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
      CommandQueuedError
    )
    const commandId = await vi.mocked(addCommand).mock.results[0]!.value
    vi.mocked(getPendingCommands).mockResolvedValue([queued(commandId)])
    await store.refreshPending()

    expect(store.pendingList[0]).toMatchObject({ attempts: 1 })
  })

  it('releases held commands when the earliest window closes, and only once', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const store = useCommandQueueStore()
    const early = queued('early', {
      method: 'DELETE',
      path: '/api/a',
      notBefore: 1_005_000,
    })
    const late = queued('late', {
      method: 'DELETE',
      path: '/api/b',
      notBefore: 1_010_000,
    })
    vi.mocked(getPendingCommands).mockResolvedValue([late, early])
    mockedApi.delete.mockResolvedValue(okResponse(null))

    await store.processQueue()
    await store.processQueue()
    await vi.advanceTimersByTimeAsync(5_010)

    expect(mockedApi.delete.mock.calls.map(([path]) => path)).toEqual([
      '/api/a',
    ])
  })

  it('[SYNC-G-1008] shows a replayed command as sent while its request is out', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValueOnce([queued('a')])
    let stateWhileOut: string | undefined
    mockedApi.put.mockImplementationOnce(async () => {
      stateWhileOut = store.mutationState('a')
      return okResponse(null)
    })

    await store.processQueue()

    expect(stateWhileOut).toBe('sent')
  })

  it('[SYNC-G-1011] counts down as each replayed command is answered, applied or rejected', async () => {
    const store = useCommandQueueStore()
    store.pendingCount = 3
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a'),
      queued('b'),
      queued('c'),
    ])
    let seen = ''
    mockedApi.put
      .mockResolvedValueOnce(okResponse(null))
      .mockRejectedValueOnce({ status: 422, message: 'Invalid' })
      .mockImplementationOnce(async () => {
        seen = `${store.pendingCount} left, ${store.progress?.done} done`
        return okResponse(null)
      })

    await store.processQueue()

    expect(seen).toBe('1 left, 2 done')
  })

  describe('when an accepted change cannot be handled here', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      mockedApi.put.mockResolvedValue(okResponse(null))
    })

    it.each([new Error('Odd data'), new TypeError('Odd data')])(
      '[SYNC-G-111] keeps a direct change and takes it off the queue: %o',
      async (error) => {
        const store = useCommandQueueStore()
        vi.mocked(processPoolResponse).mockImplementationOnce(() => {
          throw error
        })

        await store.enqueue('PUT', '/api/events/a', {})

        const commandId = await vi.mocked(addCommand).mock.results[0]!.value
        expect(removeCommand).toHaveBeenCalledWith(commandId)
        expect(store.rejections).toEqual([])
        expect(reporter.reportSyncEvent).toHaveBeenCalledWith('apply_failure', {
          messageType: 'answer',
        })
      }
    )

    it('[SYNC-G-104] goes on with the next change', async () => {
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        queued('a'),
        queued('b'),
      ])
      vi.mocked(processPoolResponse).mockImplementationOnce(() => {
        throw new TypeError('Odd data')
      })

      await useCommandQueueStore().processQueue()

      expect(removeCommand).toHaveBeenCalledWith('a')
      expect(removeCommand).toHaveBeenCalledWith('b')
    })

    it.each(['acceptDeletion', 'confirmPending'] as const)(
      '[SYNC-G-111] takes it off the queue when %s fails',
      async (step) => {
        const store = useCommandQueueStore()
        vi.spyOn(useObjectPoolStore(), step).mockImplementationOnce(() => {
          throw new Error('Odd data')
        })

        await store.enqueue(
          'PUT',
          '/api/events/a',
          {},
          {
            kind: 'update',
            objectType: 'event',
            objectId: 'evt-1',
            pendingId: 'pending-1',
          }
        )

        const commandId = await vi.mocked(addCommand).mock.results[0]!.value
        expect(removeCommand).toHaveBeenCalledWith(commandId)
        expect(store.rejections).toEqual([])
      }
    )
  })

  describe('when showing a confirmed change fails', () => {
    const update = {
      kind: 'update' as const,
      objectType: 'event' as const,
      objectId: 'evt-1',
      pendingId: 'pending-1',
    }

    function failOnce() {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      return vi
        .spyOn(useObjectPoolStore(), 'confirmPending')
        .mockImplementationOnce(() => {
          throw new Error('Odd data')
        })
    }

    it('[SYNC-G-111] still ends the other parts and calls it confirmed', async () => {
      const store = useCommandQueueStore()
      const confirmPending = failOnce()
      mockedApi.put.mockResolvedValueOnce(okResponse(null))

      await store.enqueue('PUT', '/api/events/a', {}, [
        update,
        { ...update, pendingId: 'pending-2' },
      ])

      const commandId = await vi.mocked(addCommand).mock.results[0]!.value
      expect(confirmPending).toHaveBeenCalledWith('pending-2')
      expect(store.mutationState(commandId)).toBe('confirmed')
    })

    it('[SYNC-G-111] ends the wait for its sync message', async () => {
      const store = useCommandQueueStore()
      failOnce()
      websocketMocks.followed = ['workspace:ws-1']
      mockedApi.put.mockResolvedValueOnce({
        ...okResponse(null),
        syncScopes: ['workspace:ws-1'],
      })
      await store.enqueue('PUT', '/api/events/a', {}, update)
      expect(store.awaitingCount).toBe(1)

      emitSyncApplied({
        scope: Scope.workspace('ws-1'),
        reset: false,
        confirmedMutations: [syncMutationOf(0).mutationId],
      })

      expect(store.awaitingCount).toBe(0)
      websocketMocks.followed = []
    })
  })

  // Such as a captive portal's login page: the server never saw the change,
  // or answers the same number the same way again
  it('[SYNC-G-104] keeps a change whose answer is not JSON', async () => {
    const store = useCommandQueueStore()
    mockedApi.put.mockRejectedValueOnce(new SyntaxError('Unexpected token <'))

    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
      CommandQueuedError
    )

    expect(removeCommand).not.toHaveBeenCalled()
    expect(store.rejections).toEqual([])
  })

  it('[SYNC-G-108] keeps every command and sends nothing more after a 401', async () => {
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a'), queued('b')])
    vi.mocked(dbCount).mockResolvedValue(2)
    mockedApi.put.mockRejectedValueOnce({ status: 401 })

    await store.processQueue()

    expect(mockedApi.put).toHaveBeenCalledOnce()
    expect(removeCommand).not.toHaveBeenCalled()
    expect(store.rejections).toEqual([])
  })

  it('[SYNC-G-401] drains what another tab queued only after the change in flight returns', async () => {
    const store = useCommandQueueStore()
    let answerDirect!: (value: ApiResponse<unknown>) => void
    mockedApi.put.mockImplementationOnce(
      () => new Promise((resolve) => (answerDirect = resolve))
    )
    const direct = store.enqueue('PUT', '/api/events/a', {})
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalledOnce())
    vi.mocked(getPendingCommands).mockResolvedValue([queued('b')])
    mockedApi.put.mockResolvedValue(okResponse(null))

    await store.processQueue()
    expect(mockedApi.put).toHaveBeenCalledOnce()

    answerDirect(okResponse(null))
    await direct
    await vi.waitFor(() =>
      expect(mockedApi.put).toHaveBeenCalledWith(
        '/api/events/b',
        {},
        expect.anything()
      )
    )
  })

  it('[SYNC-G-106] sends a command its own user queued', async () => {
    localStorage.setItem('tayaway_last_user_id', 'user-1')
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a', { issuerUserId: 'user-1' }),
    ])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))

    await useCommandQueueStore().processQueue()

    expect(mockedApi.put).toHaveBeenCalledOnce()
    localStorage.removeItem('tayaway_last_user_id')
  })

  it('[SYNC-G-303] lets the server bring back an object whose delete it rejected', async () => {
    const pool = useObjectPoolStore()
    const removed = [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }]
    deleteHere(makeEvent())
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      queued('a', {
        method: 'DELETE',
        path: '/api/events/evt-1',
        optimistic: { kind: 'destroy', removed },
      }),
    ])
    mockedApi.delete.mockRejectedValueOnce({ status: 403, message: 'No' })

    await useCommandQueueStore().processQueue()
    pool.importObjects(
      [makeEvent({ name: 'Newer', updatedAt: '2026-02-01T00:00:00.000Z' })],
      { scope: Scope.workspace('ws-1') }
    )

    expect(pool.get('event', 'evt-1')?.name).toBe('Newer')
  })

  it('[SYNC-G-1101] reports a replay only when it sent something, with how long it took', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    await store.processQueue()
    expect(reporter.reportSyncEvent).not.toHaveBeenCalledWith(
      'replay',
      expect.anything()
    )

    vi.mocked(getPendingCommands).mockResolvedValueOnce([queued('a')])
    mockedApi.put.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(okResponse(null)), 2_000)
        )
    )
    const drain = store.processQueue()
    await vi.advanceTimersByTimeAsync(2_100)
    await drain

    const [, details] = reporter.reportSyncEvent.mock.calls.find(
      ([kind]) => kind === 'replay'
    )!
    expect(details.ms).toBeGreaterThanOrEqual(2_000)
    expect(details.ms).toBeLessThan(3_000)
  })

  it('[SYNC-G-104] disarms a pending retry once a drain sends everything', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    mockedApi.put.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
      CommandQueuedError
    )
    expect(store.retryScheduled).toBe(true)

    vi.mocked(getPendingCommands).mockResolvedValueOnce([queued('cmd-0')])
    mockedApi.put.mockResolvedValueOnce(okResponse(null))
    const drain = store.processQueue()
    await vi.advanceTimersByTimeAsync(10)
    await drain

    expect(store.retryScheduled).toBe(false)
  })

  it('arms no retry when only a held command is left', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([
      queued('held', { notBefore: 1_005_000 }),
    ])
    vi.mocked(dbCount).mockResolvedValue(1)

    await store.processQueue()

    expect(store.retryScheduled).toBe(false)
  })

  it('sends a held command it found once its window closes', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const held = queued('held', {
      method: 'DELETE',
      path: '/api/events/held',
      notBefore: 1_005_000,
    })
    vi.mocked(getPendingCommands).mockResolvedValue([held])
    mockedApi.delete.mockResolvedValue(okResponse(null))

    await useCommandQueueStore().processQueue()
    expect(mockedApi.delete).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_010)
    expect(mockedApi.delete).toHaveBeenCalledOnce()
  })

  // A held command sent before its window closes must stop counting as
  // held, or a later change could overtake one still waiting to go out
  it.each([
    ['applied', () => mockedApi.delete.mockResolvedValueOnce(okResponse(null))],
    [
      'rejected',
      () =>
        mockedApi.delete.mockRejectedValueOnce({ status: 422, message: 'No' }),
    ],
  ])(
    '[SYNC-G-401] stops counting a held command as held once it was sent early and %s',
    async (_outcome, answer) => {
      const store = useCommandQueueStore()
      vi.mocked(addCommand).mockResolvedValueOnce('held')
      await store.hold('DELETE', '/api/events/held', 5_000)
      vi.mocked(getPendingCommands).mockResolvedValueOnce([
        queued('held', {
          method: 'DELETE',
          path: '/api/events/held',
          notBefore: Date.now() + 5_000,
        }),
      ])
      answer()
      await store.sendEverythingNow()

      vi.mocked(dbCount).mockResolvedValue(1)
      mockedApi.put.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
        CommandQueuedError
      )
      mockedApi.put.mockClear()

      await expect(store.enqueue('PUT', '/api/events/b', {})).rejects.toThrow(
        CommandQueuedError
      )
      expect(mockedApi.put).not.toHaveBeenCalledWith(
        '/api/events/b',
        {},
        expect.anything()
      )
    }
  )
})

describe('CommandQueuedError', () => {
  it('says what happened, under its own name', () => {
    const error = new CommandQueuedError()

    expect(error.name).toBe('CommandQueuedError')
    expect(error.message).toBe('Command queued for later execution')
  })
})

describe('replayFailureMessage', () => {
  it.each([
    [
      ['task item'],
      0,
      "Your task item change couldn't be saved and was undone.",
    ],
    [[null], 0, "A change couldn't be saved and was undone."],
    [['event', 'vote'], 0, "2 changes couldn't be saved and were undone."],
    [[], 1, "A change couldn't be saved."],
    [[], 2, "2 changes couldn't be saved."],
    [['event'], 1, "2 changes couldn't be saved; 1 was undone."],
    [['event', 'vote'], 1, "3 changes couldn't be saved; 2 were undone."],
  ] as const)('says %j undone and %i not', (rolledBack, unlinked, message) => {
    expect(replayFailureMessage([...rolledBack], unlinked)).toBe(message)
  })
})

describe('reasonOf', () => {
  it.each([
    [undefined, 'The server refused this change.'],
    [null, 'The server refused this change.'],
    [{ message: '' }, 'The server refused this change.'],
    [{ status: 422 }, 'The server refused this change.'],
    [{ message: 'Name is too long' }, 'Name is too long'],
    [{ message: 'Taken', conflictBy: 'Ann' }, 'Taken (Ann changed it first)'],
    [{ message: 'Taken', conflictBy: 5 }, 'Taken'],
  ])('gives %j as %j', (error, reason) => {
    expect(reasonOf(error)).toBe(reason)
  })
})

describe('labelForRefs', () => {
  it('names the first change it can, in words', () => {
    expect(labelForRefs([])).toBeNull()
    expect(
      labelForRefs([
        { kind: 'destroy', removed: [] },
        {
          kind: 'update',
          objectType: 'taskItem',
          objectId: 't',
          pendingId: 'p',
        },
      ])
    ).toBe('task item')
    expect(
      labelForRefs([
        { kind: 'destroy', removed: [{ object: makeEvent(), scopes: [] }] },
      ])
    ).toBe('event')
  })

  it('calls a task alert what the screen calls it, a reminder', () => {
    expect(
      labelForRefs([
        {
          kind: 'update',
          objectType: 'taskAlert',
          objectId: 'a',
          pendingId: 'p',
        },
      ])
    ).toBe('reminder')
  })
})

describe('commandQueue store — more of the queue', () => {
  beforeEach(() => {
    vi.useRealTimers()
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.mocked(getPendingCommands).mockReset().mockResolvedValue([])
    vi.mocked(dbCount).mockReset().mockResolvedValue(0)
    vi.mocked(removeCommand).mockReset()
    vi.mocked(setServerErrors).mockReset()
    mockedApi.put.mockReset()
    mockedApi.delete.mockReset()
    websocketMocks.state = 'authenticated'
    websocketMocks.followed = ['workspace:ws-1']
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    websocketMocks.followed = []
  })

  function queued(id: string, overrides: Record<string, unknown> = {}) {
    return {
      id,
      method: 'PUT' as const,
      path: `/api/events/${id}`,
      body: {},
      createdAt: 1,
      protocolVersion: 3,
      ...overrides,
    }
  }

  function sendsTo(path: string): number {
    return mockedApi.put.mock.calls.filter((call) => call[0] === path).length
  }

  // With one change waiting to go out, the next one must queue behind it
  async function expectNextChangeQueuedBehindAnother(
    store: ReturnType<typeof useCommandQueueStore>
  ) {
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.put.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
      CommandQueuedError
    )
    mockedApi.put.mockClear()
    await expect(store.enqueue('PUT', '/api/events/b', {})).rejects.toThrow(
      CommandQueuedError
    )
    expect(mockedApi.put).not.toHaveBeenCalledWith(
      '/api/events/b',
      {},
      expect.anything()
    )
  }

  it.each(['TimeoutError', 'AbortError'])(
    '[SYNC-G-104] keeps a change queued when its request ends in a %s',
    async (name) => {
      mockedApi.put.mockRejectedValueOnce(new DOMException('', name))

      await expect(
        useCommandQueueStore().enqueue('PUT', '/api/events/a', {})
      ).rejects.toThrow(CommandQueuedError)
    }
  )

  it('rejects a change whose request ends in another DOMException', async () => {
    const error = new DOMException('', 'NotFoundError')
    mockedApi.put.mockRejectedValueOnce(error)

    await expect(
      useCommandQueueStore().enqueue('PUT', '/api/events/a', {})
    ).rejects.toBe(error)
  })

  // Earlier tests' stores may still be draining, so these watch this
  // store's own retry flag rather than the shared storage mocks
  it('[SYNC-G-104] [SYNC-G-1108] retries when the server says, plus a little spread', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const store = useCommandQueueStore()
    mockedApi.put.mockRejectedValueOnce({ status: 429, retryAfterMs: 3_000 })
    await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
      CommandQueuedError
    )

    await vi.advanceTimersByTimeAsync(3_499)
    expect(store.retryScheduled).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.retryScheduled).toBe(false)
  })

  it('[SYNC-G-1108] arms one retry at a time, and backs off', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const store = useCommandQueueStore()
    const path = '/api/events/backoff'
    mockedApi.put.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(store.enqueue('PUT', path, {})).rejects.toThrow(
      CommandQueuedError
    )
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a', { path })])
    vi.mocked(dbCount).mockResolvedValue(2)
    await expect(store.enqueue('PUT', '/api/events/b', {})).rejects.toThrow(
      CommandQueuedError
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(sendsTo(path)).toBe(2)

    // Each retry fires at the jittered backoff: 0.999 of 5s, then of 10s
    await vi.advanceTimersByTimeAsync(4_990)
    expect(sendsTo(path)).toBe(2)
    await vi.advanceTimersByTimeAsync(10)
    expect(sendsTo(path)).toBe(3)
    await vi.advanceTimersByTimeAsync(9_980)
    expect(sendsTo(path)).toBe(3)
    await vi.advanceTimersByTimeAsync(20)
    expect(sendsTo(path)).toBe(4)
  })

  it('[SYNC-G-1108] waits out the backoff after a failed replay, even when a change arrived while it was out', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const store = useCommandQueueStore()
    const path = '/api/events/during'
    vi.mocked(getPendingCommands).mockResolvedValue([queued('a', { path })])
    vi.mocked(dbCount).mockResolvedValue(1)
    let fail: (reason: unknown) => void = () => {}
    mockedApi.put.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject))
    )
    mockedApi.put.mockRejectedValue({ status: 503, message: 'Unavailable' })
    void store.processQueue()
    await vi.advanceTimersByTimeAsync(0)
    expect(sendsTo(path)).toBe(1)

    void store.processQueue()
    fail({ status: 503, message: 'Unavailable' })
    await vi.advanceTimersByTimeAsync(4_990)
    expect(sendsTo(path)).toBe(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(sendsTo(path)).toBe(2)
  })

  describe('when the server fails on a change', () => {
    const path = '/api/events/fails'
    let rows: StoredCommand[]

    async function drain(): Promise<void> {
      void useCommandQueueStore().processQueue()
      await vi.advanceTimersByTimeAsync(0)
    }

    beforeEach(() => {
      vi.useFakeTimers()
      // The middle of the spread, so each try comes at its own time plus the
      // half second a known time gets
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      rows = [queued('a', { path })]
      vi.mocked(getPendingCommands).mockImplementation(async () => rows)
      vi.mocked(dbCount).mockResolvedValue(1)
      vi.mocked(removeCommand).mockImplementation(async (id) => {
        rows = rows.filter((row) => row.id !== id)
      })
      vi.mocked(setServerErrors).mockImplementation(
        async (id, serverErrors) => {
          rows = rows.map((row) => {
            if (row.id === id) {
              return { ...row, serverErrors }
            } else {
              return row
            }
          })
        }
      )
    })

    it.each([500, 501, 520])(
      '[SYNC-G-104] keeps it and tries again after a %i',
      async (status) => {
        vi.mocked(addCommand).mockResolvedValueOnce('a')
        mockedApi.put.mockRejectedValueOnce({ status, message: 'Failed' })
        const store = useCommandQueueStore()

        await expect(store.enqueue('PUT', path, {})).rejects.toThrow(
          CommandQueuedError
        )

        expect(store.rejections).toEqual([])
        expect(store.retryScheduled).toBe(true)
      }
    )

    it('[SYNC-G-104] gives up after three more tries in about 35 seconds', async () => {
      mockedApi.put.mockRejectedValue({ status: 500, message: 'Failed' })
      const store = useCommandQueueStore()

      await drain()
      expect(sendsTo(path)).toBe(1)
      await vi.advanceTimersByTimeAsync(5_510)
      expect(sendsTo(path)).toBe(2)
      await vi.advanceTimersByTimeAsync(10_510)
      expect(sendsTo(path)).toBe(3)
      await vi.advanceTimersByTimeAsync(19_500)
      expect(sendsTo(path)).toBe(3)
      expect(store.rejections).toEqual([])
      await vi.advanceTimersByTimeAsync(1_100)

      expect(sendsTo(path)).toBe(4)
      expect(store.rejections).toMatchObject([{ id: 'a', reason: 'Failed' }])
    })

    it('[SYNC-G-104] still gives it that long when something else sends it sooner', async () => {
      mockedApi.put.mockRejectedValue({ status: 500, message: 'Failed' })
      const store = useCommandQueueStore()

      for (let i = 0; i < 6; i++) {
        await drain()
      }
      expect(sendsTo(path)).toBe(6)
      await vi.advanceTimersByTimeAsync(34_000)
      expect(store.rejections).toEqual([])
      await vi.advanceTimersByTimeAsync(3_000)

      expect(store.rejections).toHaveLength(1)
    })

    it('[SYNC-G-104] counts the tries before a restart', async () => {
      mockedApi.put.mockRejectedValue({ status: 500, message: 'Failed' })

      for (let i = 0; i < 4; i++) {
        setActivePinia(createPinia())
        await drain()
        useCommandQueueStore().$reset()
        await vi.advanceTimersByTimeAsync(30_000)
      }

      expect(sendsTo(path)).toBe(4)
      expect(rows).toEqual([])
    })

    it('[SYNC-G-104] does not wait longer when the clock is set back', async () => {
      mockedApi.put.mockRejectedValue({ status: 500, message: 'Failed' })

      await drain()
      vi.setSystemTime(Date.now() - 60 * 60 * 1000)
      await vi.advanceTimersByTimeAsync(40_000)

      expect(rows).toEqual([])
    })

    it('[SYNC-G-104] sends the changes after it once it gave up', async () => {
      rows.push(queued('b', { path: '/api/events/next' }))
      mockedApi.put.mockImplementation(async (sentTo) => {
        if (sentTo === path) {
          throw { status: 500, message: 'Failed' }
        } else {
          return okResponse(null)
        }
      })

      await drain()
      await vi.advanceTimersByTimeAsync(34_000)
      expect(rows).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(3_000)

      expect(rows).toEqual([])
    })

    // They would be lost with the queue
    it('sends the changes after it at once when signing out', async () => {
      const next = '/api/events/next'
      rows.push(queued('b', { path: next }))
      mockedApi.put.mockImplementation(async (sentTo) => {
        if (sentTo === path) {
          throw { status: 500, message: 'Failed' }
        } else {
          return okResponse(null)
        }
      })

      void useCommandQueueStore().sendEverythingNow()
      await vi.advanceTimersByTimeAsync(100)

      expect(sendsTo(next)).toBe(1)
      expect(rows).toEqual([])
    })

    it('[SYNC-G-104] counts the tries when the storage fails too', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.mocked(setServerErrors).mockRejectedValue(new Error('Full'))
      mockedApi.put.mockRejectedValue({ status: 500, message: 'Failed' })
      const store = useCommandQueueStore()

      await drain()
      await vi.advanceTimersByTimeAsync(34_000)
      expect(store.rejections).toEqual([])
      await vi.advanceTimersByTimeAsync(3_000)

      expect(store.rejections).toHaveLength(1)
      expect(sendsTo(path)).toBe(4)
    })
  })

  it('[SYNC-G-401] counts a held command as waiting to go out the moment its window closes', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] })
    const store = useCommandQueueStore()
    await store.hold('DELETE', '/api/events/held', 5_000)
    vi.setSystemTime(1_005_000)
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.put.mockClear()

    await expect(store.enqueue('PUT', '/api/events/b', {})).rejects.toThrow(
      CommandQueuedError
    )
    expect(mockedApi.put).not.toHaveBeenCalled()
  })

  it('cancels nothing for a command it does not hold', async () => {
    vi.mocked(getCommand).mockResolvedValueOnce(undefined)
    const store = useCommandQueueStore()
    store.pendingCount = 1

    expect(await store.cancelHeld('nope')).toBe(false)
    expect(store.pendingCount).toBe(1)
  })

  it('[SYNC-G-101] forgets a cancelled held delete entirely', async () => {
    const store = useCommandQueueStore()
    const pool = useObjectPoolStore()
    const removed = [{ object: makeEvent(), scopes: [Scope.workspace('ws-1')] }]
    vi.mocked(addCommand).mockResolvedValueOnce('held')
    await store.hold('DELETE', '/api/events/evt-1', 5_000, undefined, {
      kind: 'destroy',
      removed,
    })
    vi.mocked(getCommand).mockResolvedValueOnce({
      ...queued('held', { method: 'DELETE', path: '/api/events/evt-1' }),
      notBefore: Date.now() + 5_000,
      optimistic: { kind: 'destroy', removed },
    })

    expect(await store.cancelHeld('held')).toBe(true)
    expect(store.pendingCount).toBe(0)
    pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
    expect(pool.get('event', 'evt-1')).toBeDefined()
    await expectNextChangeQueuedBehindAnother(store)
  })

  it('[SYNC-G-504] sends the values seen for the change that has them', async () => {
    mockedApi.put.mockResolvedValue(okResponse(null))
    const store = useCommandQueueStore()

    await store.enqueue('PUT', '/api/events/evt-1', {}, [
      { kind: 'create', objectType: 'vote', objectId: 'v-1' },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-0',
        pendingId: 'p-0',
      },
      {
        kind: 'update',
        objectType: 'event',
        objectId: 'evt-1',
        pendingId: 'p-1',
        base: { name: 'Old' },
      },
    ])

    expect(mockedApi.put.mock.calls[0]![2].syncBase).toEqual({
      objectType: 'event',
      objectId: 'evt-1',
      values: { name: 'Old' },
    })
  })

  it('[SYNC-G-108] hands an expired session over to signing in again', async () => {
    mockedApi.put.mockRejectedValueOnce({ status: 401 })

    await expect(
      useCommandQueueStore().enqueue('PUT', '/api/events/a', {})
    ).rejects.toThrow(CommandQueuedError)

    expect(sessionExpired.handleSessionExpired).toHaveBeenCalled()
  })

  it('[SYNC-G-1102] reports a rejection without a status as just that', async () => {
    mockedApi.put.mockRejectedValueOnce(new Error('Broken'))

    await expect(
      useCommandQueueStore().enqueue('PUT', '/api/events/a', {})
    ).rejects.toThrow('Broken')

    const rejection = vi
      .mocked(reporter.reportSyncEvent)
      .mock.calls.find(([name]) => name === 'rejection')
    expect(rejection![1]).toStrictEqual({ method: 'PUT' })
  })

  describe('rejections from before', () => {
    const rejection = (id: string) => ({
      id,
      label: 'event',
      reason: 'Gone',
      method: 'PUT' as const,
      path: `/api/events/${id}`,
      body: {},
      rejectedAt: 1,
    })

    async function storeWith(...ids: string[]) {
      vi.mocked(getRejections).mockResolvedValueOnce(ids.map(rejection))
      const store = useCommandQueueStore()
      await store.initialize()
      return store
    }

    it('[SYNC-G-601] acknowledges only the one it is asked to', async () => {
      const store = await storeWith('r-1', 'r-2')

      await store.acknowledgeRejection('r-1')

      expect(store.rejections.map((r) => r.id)).toEqual(['r-2'])
    })

    it('retries nothing for a rejection it does not have', async () => {
      const store = await storeWith('r-1')

      await store.retryRejection('nope')

      expect(store.rejections.map((r) => r.id)).toEqual(['r-1'])
      expect(mockedApi.put).not.toHaveBeenCalled()
    })

    it('[SYNC-G-601] passes on a retry the server rejects again, and keeps one that is queued', async () => {
      const store = await storeWith('r-1', 'r-2')
      const again = { status: 422, message: 'Still no' }
      mockedApi.put
        .mockRejectedValueOnce(again)
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))

      await expect(store.retryRejection('r-1')).rejects.toBe(again)
      await expect(store.retryRejection('r-2')).resolves.toBeUndefined()
    })
  })

  it('[SYNC-G-1003] lists a numbered command as sent, keeps a state it knows, and says what is contested', async () => {
    const store = useCommandQueueStore()
    let answer!: (value: ApiResponse<unknown>) => void
    mockedApi.put.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    )
    const direct = store.enqueue('PUT', '/api/events/a', {})
    await vi.waitFor(() => expect(mockedApi.put).toHaveBeenCalled())
    const directId = await vi.mocked(addCommand).mock.results[0]!.value
    vi.mocked(getPendingCommands).mockResolvedValue([
      queued(directId),
      queued('numbered', { mutationId: 7, clientId: 'client-1' }),
      queued('fresh'),
    ])

    await store.refreshPending()

    expect(
      store.pendingList.map((row) => `${row.id}:${row.state}:${row.contested}`)
    ).toEqual([
      `${directId}:sent:false`,
      'numbered:sent:false',
      'fresh:queued:false',
    ])
    answer(okResponse(null))
    await direct
  })

  it('[SYNC-G-115] sends everything only after a direct send under way has ended', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    const path = '/api/events/under-way'
    let answer: ((value: ApiResponse<unknown>) => void) | undefined
    mockedApi.put.mockImplementation((calledPath) => {
      if (calledPath === path) {
        return new Promise((resolve) => (answer = resolve))
      }
      return Promise.resolve(okResponse(null))
    })
    const direct = store.enqueue('PUT', path, {})
    await vi.advanceTimersByTimeAsync(10)

    let done = false
    void store.sendEverythingNow().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(500)
    expect(done).toBe(false)

    answer!(okResponse(null))
    await direct
    await vi.advanceTimersByTimeAsync(500)
    expect(done).toBe(true)
  })

  it.each([401, 426])(
    '[SYNC-G-108] sends nothing more once a drain is answered %i, though another drain was asked for meanwhile',
    async (status) => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()
      let refuse: ((error: unknown) => void) | undefined
      mockedApi.put.mockImplementation(
        () => new Promise((_resolve, reject) => (refuse = reject))
      )
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-0',
          method: 'PUT',
          path: '/api/events/a',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      void store.processQueue()
      await vi.advanceTimersByTimeAsync(10)
      void store.processQueue()

      refuse!({ status })
      await vi.advanceTimersByTimeAsync(500)

      expect(mockedApi.put).toHaveBeenCalledTimes(1)
    }
  )

  it.each([401, 426])(
    '[SYNC-G-108] sends nothing more once a direct send is answered %i, though a drain was asked for meanwhile',
    async (status) => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()
      let refuse: ((error: unknown) => void) | undefined
      mockedApi.put.mockImplementation(
        () => new Promise((_resolve, reject) => (refuse = reject))
      )
      const direct = store.enqueue('PUT', '/api/events/a', {})
      direct.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(10)
      vi.mocked(getPendingCommands).mockResolvedValue([
        {
          id: 'cmd-0',
          method: 'PUT',
          path: '/api/events/a',
          body: {},
          createdAt: 1,
          protocolVersion: 3,
        },
      ])
      void store.processQueue()

      refuse!({ status })
      await vi.advanceTimersByTimeAsync(500)

      expect(mockedApi.put).toHaveBeenCalledTimes(1)
    }
  )

  it('[SYNC-G-108] sends a command again when the refusal was about the session before this one', async () => {
    vi.useFakeTimers()
    websocketMocks.state = 'authenticated'
    const store = useCommandQueueStore()
    vi.mocked(getPendingCommands).mockResolvedValue([
      {
        id: 'cmd-0',
        method: 'PUT',
        path: '/api/events/a',
        body: {},
        createdAt: 1,
        protocolVersion: 3,
      },
    ])
    vi.mocked(dbCount).mockResolvedValue(1)
    mockedApi.put
      .mockRejectedValueOnce(new EarlierSessionError())
      .mockResolvedValue(okResponse(null))
    sessionExpired.handleSessionExpired.mockClear()

    void store.processQueue()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockedApi.put.mock.calls.length).toBeGreaterThan(1)
    expect(sessionExpired.handleSessionExpired).not.toHaveBeenCalled()
  })

  it('[SYNC-G-108] keeps a new command refused for the session before this one', async () => {
    mockedApi.put.mockRejectedValueOnce(new EarlierSessionError())
    sessionExpired.handleSessionExpired.mockClear()

    await expect(
      useCommandQueueStore().enqueue('PUT', '/api/events/a', {})
    ).rejects.toThrow(CommandQueuedError)

    expect(removeCommand).not.toHaveBeenCalled()
    expect(sessionExpired.handleSessionExpired).not.toHaveBeenCalled()
  })

  it('tells how many rejections storage holds, whether or not it started', async () => {
    vi.mocked(getRejections).mockResolvedValueOnce([
      {
        id: 'a',
        label: null,
        reason: 'x',
        method: 'PUT',
        path: '/p',
        rejectedAt: 1,
      },
      {
        id: 'b',
        label: null,
        reason: 'x',
        method: 'PUT',
        path: '/p',
        rejectedAt: 2,
      },
    ])
    const store = useCommandQueueStore()

    expect(await store.storedRejectionCount()).toBe(2)
  })

  it('tells its client id and what storage holds, whether or not it started', async () => {
    vi.mocked(currentClientId).mockResolvedValueOnce('client-9')
    vi.mocked(dbCount).mockResolvedValueOnce(4)
    const store = useCommandQueueStore()

    expect(await store.clientId()).toBe('client-9')
    expect(await store.storedCount()).toBe(4)
  })

  it('tells which commands storage holds, whether or not it started', async () => {
    vi.mocked(getPendingCommands).mockResolvedValueOnce([
      { id: 'cmd-1', method: 'PUT', path: '/api/events/a', createdAt: 1 },
      { id: 'cmd-2', method: 'DELETE', path: '/api/events/b', createdAt: 2 },
    ])
    const store = useCommandQueueStore()

    expect(await store.storedCommandIds()).toEqual(['cmd-1', 'cmd-2'])
  })

  it('[SYNC-G-407] waits again instead of pulling when the confirmation is late while offline', async () => {
    vi.useFakeTimers()
    const store = useCommandQueueStore()
    mockedApi.put.mockResolvedValueOnce({
      data: null,
      status: 200,
      syncScopes: ['workspace:ws-1'],
    })
    await store.enqueue('PUT', '/api/events/a', {})
    websocketMocks.state = 'disconnected'

    await vi.advanceTimersByTimeAsync(10_000)
    expect(websocketMocks.pullScope).not.toHaveBeenCalled()
    expect(store.awaitingCount).toBe(1)

    websocketMocks.state = 'authenticated'
    await vi.advanceTimersByTimeAsync(10_000)
    expect(websocketMocks.pullScope).toHaveBeenCalledWith('workspace:ws-1')
  })

  it('[SYNC-G-403] counts a change as included once a later message included a later one', async () => {
    const store = useCommandQueueStore()
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [5],
      reset: false,
    })
    emitSyncApplied({
      scope: Scope.workspace('ws-1'),
      confirmedMutations: [3],
      reset: false,
    })
    vi.mocked(assignMutationId).mockResolvedValueOnce({
      clientId: 'client-1',
      mutationId: 4,
    })
    mockedApi.put.mockResolvedValueOnce({
      data: null,
      status: 200,
      syncScopes: ['workspace:ws-1'],
    })

    await store.enqueue('PUT', '/api/events/a', {})

    expect(store.awaitingCount).toBe(0)
  })

  describe('a reset', () => {
    it('[SYNC-G-115] stops a held release and an armed retry', async () => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()
      const path = '/api/events/held-at-reset'
      vi.mocked(getPendingCommands).mockResolvedValue([
        queued('held', {
          method: 'DELETE',
          path,
          notBefore: Date.now() + 5_000,
        }),
      ])
      await store.hold('DELETE', path, 5_000)
      mockedApi.put.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(store.enqueue('PUT', '/api/events/a', {})).rejects.toThrow(
        CommandQueuedError
      )

      store.$reset()
      await vi.advanceTimersByTimeAsync(70_000)

      expect(store.retryScheduled).toBe(false)
      expect(mockedApi.delete).not.toHaveBeenCalledWith(path, expect.anything())
    })

    it('[SYNC-G-115] deletes the queue too, after stopping a held release', async () => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()
      await store.hold('DELETE', '/api/events/held', 5_000)
      vi.mocked(getPendingCommands).mockClear()

      await store.reset()
      await vi.advanceTimersByTimeAsync(10_000)

      expect(clearAll).toHaveBeenCalled()
      expect(getPendingCommands).not.toHaveBeenCalled()
    })

    it('[SYNC-G-115] forgets what the old client awaited and which of its numbers were included', async () => {
      vi.useFakeTimers()
      const store = useCommandQueueStore()
      emitSyncApplied({
        scope: Scope.workspace('ws-1'),
        confirmedMutations: [9],
        reset: false,
      })
      mockedApi.put.mockResolvedValue({
        data: null,
        status: 200,
        syncScopes: ['workspace:ws-1'],
      })
      await store.enqueue('PUT', '/api/events/a', {})
      expect(store.awaitingCount).toBe(1)

      store.$reset()
      expect(store.awaitingCount).toBe(0)
      expect(vi.getTimerCount()).toBe(0)

      vi.mocked(assignMutationId).mockResolvedValueOnce({
        clientId: 'client-2',
        mutationId: 1,
      })
      await store.enqueue('PUT', '/api/events/b', {})
      expect(store.awaitingCount).toBe(1)
    })

    it('[SYNC-G-115] forgets which commands were held', async () => {
      const store = useCommandQueueStore()
      await store.hold('DELETE', '/api/events/held', 5_000)

      store.$reset()

      await expectNextChangeQueuedBehindAnother(store)
    })
  })
})
