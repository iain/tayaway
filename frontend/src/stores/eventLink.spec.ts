import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { rawApi } from '@/api/client'
import { Scope } from '@/api/scope'
import { makeEvent } from '@/test/factories'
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

function connect(): void {
  const socket = useWebSocketStore()
  socket.state = 'authenticated'
  socket.hasSynced = true
}

describe('eventLink store', () => {
  let caughtUp: () => void
  let catchUp: ReturnType<typeof vi.fn>
  let switchWorkspace: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setActivePinia(createPinia())
    get.mockReset()
    const workspaces = useWorkspaceStore()
    workspaces.currentWorkspaceId = 'ws-1'
    switchWorkspace = vi
      .spyOn(workspaces, 'switchWorkspace')
      .mockImplementation(async (id) => {
        workspaces.currentWorkspaceId = id
        useWebSocketStore().hasSynced = false
      }) as never
    catchUp = vi
      .spyOn(useWebSocketStore(), 'catchUp')
      .mockReturnValue(
        new Promise<void>((resolve) => (caughtUp = resolve))
      ) as never
  })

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

    useObjectPoolStore().importObjects([makeEvent({ workspaceId: 'ws-2' })], {
      scope: Scope.workspace('ws-2'),
    })
    useWebSocketStore().hasSynced = true
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
    expect(catchUp).not.toHaveBeenCalled()
  })

  it('leaves the workspace to start-up when that has yet to choose one', async () => {
    const workspaces = useWorkspaceStore()
    workspaces.currentWorkspaceId = null
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()

    expect(workspaces.linkedWorkspaceId).toBe('ws-2')
    expect(switchWorkspace).not.toHaveBeenCalled()

    // The cache shows the last workspace until the server's list is in
    workspaces.currentWorkspaceId = 'ws-1'
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(true)

    workspaces.currentWorkspaceId = 'ws-2'
    connect()
    await flushPromises()
    expect(catchUp).toHaveBeenCalledWith('workspace:ws-2')
  })

  it.each([403, 404])(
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

  it('offline, an event it lacks is just missing, and is asked for again once connected', async () => {
    get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const link = useEventLinkStore()

    link.open('evt-1')
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)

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
