import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Ref } from 'vue'
import { rawApi } from '@/api/client'
import { Scope } from '@/api/scope'
import { makeEvent, makeWorkspace } from '@/test/factories'
import { useEventLinkStore } from './eventLink'
import { useObjectPoolStore } from './objectPool'
import { stubSynced } from '@/test/stubSynced'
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

let hasSynced: Ref<boolean>

function connect(): void {
  const socket = useWebSocketStore()
  socket.state = 'authenticated'
  hasSynced.value = true
}

describe('eventLink store', () => {
  let caughtUp: () => void
  let catchUp: ReturnType<typeof vi.fn>
  let switchWorkspace: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setActivePinia(createPinia())
    get.mockReset()
    const workspaces = useWorkspaceStore()
    hasSynced = stubSynced(false)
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
        hasSynced.value = false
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
    await vi.waitFor(() => expect(hasSynced.value).toBe(false))

    useObjectPoolStore().importObjects([makeEvent({ workspaceId: 'ws-2' })], {
      scope: Scope.workspace('ws-2'),
    })
    hasSynced.value = true
    await flushPromises()
    expect(link.isFinding('evt-1')).toBe(false)
    expect(catchUp).not.toHaveBeenCalled()
  })

  it('opens the workspace once start-up has chosen one', async () => {
    const workspaces = useWorkspaceStore()
    workspaces.currentWorkspaceId = null
    serverHasEventIn('ws-2')
    const link = useEventLinkStore()

    link.open('evt-1')
    useWebSocketStore().state = 'authenticated'
    await flushPromises()
    expect(switchWorkspace).not.toHaveBeenCalled()
    expect(link.isFinding('evt-1')).toBe(true)

    workspaces.currentWorkspaceId = 'ws-1'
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

  describe('for an event this device has, in another workspace', () => {
    function haveEvent(): void {
      useObjectPoolStore().importObjects([makeEvent({ workspaceId: 'ws-2' })], {
        scope: Scope.workspace('ws-2'),
      })
    }

    it('opens its workspace, without asking the server', () => {
      haveEvent()
      useEventLinkStore().open('evt-1')

      expect(switchWorkspace).toHaveBeenCalledExactlyOnceWith('ws-2')
      expect(get).not.toHaveBeenCalled()
    })

    it('leaves its workspace to start-up, when that has yet to choose one', () => {
      haveEvent()
      const workspaces = useWorkspaceStore()
      workspaces.currentWorkspaceId = null

      useEventLinkStore().open('evt-1')

      expect(switchWorkspace).not.toHaveBeenCalled()
      expect(workspaces.linkedWorkspaceId).toBe('ws-2')
    })

    it('opens its workspace when the event comes from the cache, offline', async () => {
      get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const link = useEventLinkStore()
      link.open('evt-1')
      await flushPromises()

      haveEvent()
      await flushPromises()

      expect(switchWorkspace).toHaveBeenCalledExactlyOnceWith('ws-2')
      expect(link.isPending('evt-1')).toBe(false)
    })

    it('says so when the user goes to another workspace', async () => {
      haveEvent()
      const link = useEventLinkStore()
      link.open('evt-1')
      await flushPromises()
      expect(link.switchedAwayFrom).toBeNull()

      useWorkspaceStore().currentWorkspaceId = 'ws-3'
      await flushPromises()

      expect(link.switchedAwayFrom).toBe('evt-1')
      link.open('evt-1')
      expect(link.switchedAwayFrom).toBeNull()
    })

    it('says nothing of a switch once the page is left', async () => {
      haveEvent()
      const link = useEventLinkStore()
      link.open('evt-1')
      await flushPromises()
      link.leave()

      useWorkspaceStore().currentWorkspaceId = 'ws-3'
      await flushPromises()

      expect(link.switchedAwayFrom).toBeNull()
    })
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
    expect(link.switchedAwayFrom).toBe('evt-1')
  })
})
