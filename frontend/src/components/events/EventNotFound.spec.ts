import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { rawApi } from '@/api/client'
import { useEventLinkStore } from '@/stores/eventLink'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import EventNotFound from './EventNotFound.vue'

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  rawApi: { get: vi.fn() },
}))

const get = vi.mocked(rawApi.get)

describe('EventNotFound', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    get.mockReset()
  })

  // Its watchers outlive the test
  afterEach(() => useEventLinkStore().leave())

  async function followLink(): Promise<VueWrapper> {
    useEventLinkStore().open('evt-1')
    await flushPromises()
    return mount(EventNotFound, { props: { eventId: 'evt-1' } })
  }

  it('waits for a connection when the server could not be asked', async () => {
    get.mockRejectedValue(new TypeError('Failed to fetch'))

    const page = await followLink()

    expect(page.text()).toBe('Waiting for a connection…')
  })

  it('goes on waiting while it tries to connect', async () => {
    get.mockRejectedValue(new TypeError('Failed to fetch'))
    const page = await followLink()

    useWebSocketStore().state = 'connecting'
    await flushPromises()

    expect(page.text()).toBe('Waiting for a connection…')
  })

  it('says so when the server does not know the event', async () => {
    get.mockRejectedValue({ status: 404, message: 'Event not found' })

    const page = await followLink()

    expect(page.text()).toBe('Event not found')
  })

  it('does not blame the connection when there is one', async () => {
    const socket = useWebSocketStore()
    const workspaces = useWorkspaceStore()
    workspaces.currentWorkspaceId = 'ws-1'
    socket.state = 'authenticated'
    socket.hasSynced = true
    vi.spyOn(socket, 'catchUp').mockResolvedValue()
    get.mockRejectedValue({ status: 500, message: 'Oops' })

    const page = await followLink()

    expect(useEventLinkStore().isPending('evt-1')).toBe(true)
    expect(useEventLinkStore().isFinding('evt-1')).toBe(false)
    expect(page.text()).toBe('Event not found')
  })
})
