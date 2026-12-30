import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { rawApi } from '@/api/client'
import { Scope } from '@/api/scope'
import { makeEvent, makeWorkspace } from '@/test/factories'
import { useEventLinkStore } from './eventLink'
import { useObjectPoolStore } from './objectPool'
import { useWebSocketStore } from './websocket'
import { useWorkspaceStore } from './workspace'

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  rawApi: { get: vi.fn() },
}))

const get = vi.mocked(rawApi.get)

function serverHasEventIn(workspaceId: string): void {
  get.mockResolvedValue({
    data: { objects: [makeEvent({ workspaceId })] },
    status: 200,
  })
}

// Stands in for the store's own, which only sync messages change
const caughtUpScopes = ref<Scope[]>([])

function connect(): void {
  const socket = useWebSocketStore()
  socket.state = 'authenticated'
  socket.hasSynced = true
  caughtUpScopes.value = [
    Scope.workspace(useWorkspaceStore().currentWorkspaceId!),
  ]
}

describe('eventLink store', () => {
  let caughtUp: () => void
  let catchUp: ReturnType<typeof vi.fn>
  let switchWorkspace: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setActivePinia(createPinia())
    get.mockReset()
    const workspaces = useWorkspaceStore()
    const socket = useWebSocketStore()
    caughtUpScopes.value = []
    Object.assign(socket, { caughtUpScopes })
    workspaces.currentWorkspaceId = 'ws-1'
    useObjectPoolStore().importObjects(
      ['ws-1', 'ws-2', 'ws-3'].map((id) => makeWorkspace({ id })),
      { scope: Scope.personal() }
    )
    // As the store does it: the socket hears of it a moment later
    switchWorkspace = vi
      .spyOn(workspaces, 'switchWorkspace')
      .mockImplementation(async (id) => {
        workspaces.currentWorkspaceId = id
        await new Promise((resolve) => setTimeout(resolve, 0))
        socket.hasSynced = false
      }) as never
    catchUp = vi
      .spyOn(useWebSocketStore(), 'catchUp')
      .mockReturnValue(
        new Promise<void>((resolve) => (caughtUp = resolve))
      ) as never
  })

  // Its watchers outlive the test
  afterEach(() => useEventLinkStore().leave())

  it('does not ask about an event this device has', () => {
    useObjectPoolStore().importObjects([makeEvent()], {
      scope: Scope.workspace('ws-1'),
    })

    useEventLinkStore().open('evt-1')

    expect(get).not.toHaveBeenCalled()
    expect(useEventLinkStore().isFinding('evt-1')).toBe(false)
  })

  // SYNC-S-017: an event that exists but hasn't arrived isn't "not found"
  it('[SYNC-G-1009] is finding an event it lacks until it has caught up with its workspace', async () => {
    connect()
    serverHasEventIn('ws-1')
    const link = useEventLinkStore()

    link.open('evt-1')
    expect(link.isFinding('evt-1')).toBe(true)
    await flushPromises()

    expect(switchWorkspace).not.toHaveBeenCalled()
    expect(catchUp).toHaveBeenCalledWith('workspace:ws-1')
    expect(link.isFinding('evt-1')).toBe(true)
    caughtUp()
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
  })

  it("opens the event's workspace and waits for it to arrive", async () => {
    connect()
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()

    expect(switchWorkspace).toHaveBeenCalledWith('ws-2')
    expect(link.isFinding('evt-1')).toBe(true)
    await vi.waitFor(() => expect(useWebSocketStore().hasSynced).toBe(false))

    useObjectPoolStore().importObjects([makeEvent({ workspaceId: 'ws-2' })], {
      scope: Scope.workspace('ws-2'),
    })
    useWebSocketStore().hasSynced = true
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
    expect(catchUp).not.toHaveBeenCalled()
  })

  // Start-up may still be loading another workspace, whose late data would
  // end up in this one
  it('opens the workspace only once start-up has settled on one', async () => {
    const workspaces = useWorkspaceStore()
    const socket = useWebSocketStore()
    workspaces.currentWorkspaceId = null
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()
    workspaces.currentWorkspaceId = 'ws-1'
    socket.state = 'authenticated'
    socket.hasSynced = true
    await flushPromises()
    expect(switchWorkspace).not.toHaveBeenCalled()
    expect(link.isFinding('evt-1')).toBe(true)

    caughtUpScopes.value = [Scope.workspace('ws-1')]
    await flushPromises()
    expect(switchWorkspace).toHaveBeenCalledWith('ws-2')
  })

  it('leaving the event before start-up has settled opens nothing later', async () => {
    const workspaces = useWorkspaceStore()
    workspaces.currentWorkspaceId = null
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()
    link.leave()
    workspaces.currentWorkspaceId = 'ws-1'
    connect()
    await flushPromises()

    expect(switchWorkspace).not.toHaveBeenCalled()
    expect(workspaces.linkedWorkspaceId).toBeNull()
  })

  it('start-up leaving a workspace that is no longer theirs keeps the link', async () => {
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    useWorkspaceStore().initialize(['ws-2', 'ws-3'])
    useWorkspaceStore().currentWorkspaceId = 'ws-3'
    connect()
    await flushPromises()

    expect(switchWorkspace).toHaveBeenCalledWith('ws-2')
  })

  it('a switch made offline wins over a link waiting for the connection', async () => {
    serverHasEventIn('ws-2')
    get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useEventLinkStore().open('evt-1')
    await flushPromises()

    useWorkspaceStore().currentWorkspaceId = 'ws-3'
    await flushPromises()
    connect()
    await flushPromises()

    expect(switchWorkspace).not.toHaveBeenCalled()
  })

  it('does not wait forever for a workspace that never finishes loading', async () => {
    vi.useFakeTimers()
    try {
      serverHasEventIn('ws-2')
      useEventLinkStore().open('evt-1')
      useWebSocketStore().state = 'authenticated'
      await vi.advanceTimersByTimeAsync(1_000)
      expect(switchWorkspace).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(5_000)
      expect(switchWorkspace).toHaveBeenCalledWith('ws-2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops saying it is finding the event when the connection drops', async () => {
    connect()
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()
    link.open('evt-1')
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(true)

    useWebSocketStore().state = 'disconnected'
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
    expect(link.isPending('evt-1')).toBe(true)

    connect()
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(true)
  })

  it('asks only the events address, whatever the link says', () => {
    get.mockReturnValue(new Promise(() => {}))
    useEventLinkStore().open('../../ws')
    expect(get.mock.calls[0]![0]).toBe('/events/..%2F..%2Fws')
  })

  it.each([403, 404, 410])(
    'takes a %i as the event not being there',
    async (status) => {
      connect()
      get.mockRejectedValue({ status, message: 'No' })
      const link = useEventLinkStore()

      link.open('evt-1')
      await flushPromises()

      expect(link.isFinding('evt-1')).toBe(false)
      expect(catchUp).not.toHaveBeenCalled()
    }
  )

  it('catches up the current workspace when the server gives no answer', async () => {
    connect()
    get.mockRejectedValue(new TypeError('Failed to fetch'))
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()

    expect(catchUp).toHaveBeenCalledWith('workspace:ws-1')
    caughtUp()
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
  })

  it('offline, an event it lacks waits for a connection, and is asked for again then', async () => {
    get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
    expect(link.isWaitingForConnection('evt-1')).toBe(true)

    serverHasEventIn('ws-2')
    connect()
    await flushPromises()
    expect(switchWorkspace).toHaveBeenCalledWith('ws-2')
  })

  it('a reconnect does not ask again about what was answered', async () => {
    connect()
    get.mockRejectedValue({ status: 404, message: 'No' })
    useEventLinkStore().open('evt-1')
    await flushPromises()

    useWebSocketStore().state = 'disconnected'
    await flushPromises()
    connect()
    await flushPromises()

    expect(get).toHaveBeenCalledTimes(1)
  })

  it('an answer that comes after the user left the event changes nothing', async () => {
    connect()
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    link.leave()
    await flushPromises()

    expect(switchWorkspace).not.toHaveBeenCalled()
  })

  it('the user switching workspace meanwhile wins', async () => {
    connect()
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    useWorkspaceStore().currentWorkspaceId = 'ws-3'
    await flushPromises()

    expect(switchWorkspace).not.toHaveBeenCalled()
    expect(link.isFinding('evt-1')).toBe(false)
  })
})
