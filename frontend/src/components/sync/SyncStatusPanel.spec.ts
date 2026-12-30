import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const status = reactive({
  connection: 'connected' as 'connected' | 'degraded' | 'offline',
  lastContactAt: Date.now() as number | null,
  possiblyOutOfDate: false,
  everythingSaved: true,
  stillDownloading: false,
  storageAtRisk: false,
  retryNow: vi.fn(),
  repair: vi.fn(),
  diagnostics: vi.fn(() => ({ connection: 'connected' })),
})
const queue = reactive({
  pendingList: [] as Record<string, unknown>[],
  rejections: [] as Record<string, unknown>[],
  progress: null as { total: number; done: number } | null,
  acknowledgeRejection: vi.fn(),
  retryRejection: vi.fn(),
})

vi.mock('@/stores/syncStatus', () => ({ useSyncStatusStore: () => status }))
vi.mock('@/stores/commandQueue', () => ({ useCommandQueueStore: () => queue }))
const retry = vi.fn()
const superseded = vi.fn(() => false)
vi.mock('@/composables/useRetryRejection', () => ({
  useRetryRejection: () => ({ retry }),
  isSuperseded: () => superseded(),
}))

import SyncStatusPanel from './SyncStatusPanel.vue'

function render() {
  return mount(SyncStatusPanel, {
    props: { open: true },
    global: { stubs: { TimeAnchor: true } },
  })
}

describe('SyncStatusPanel', () => {
  beforeEach(() => {
    superseded.mockReset().mockReturnValue(false)
    status.connection = 'connected'
    status.possiblyOutOfDate = false
    status.stillDownloading = false
    status.everythingSaved = true
    queue.pendingList = []
    queue.rejections = []
    queue.progress = null
    vi.clearAllMocks()
  })

  it('says which version this device runs, with a way to update it', () => {
    const wrapper = render()

    expect(wrapper.text()).toContain('Version development')
    expect(wrapper.find('[data-testid="check-for-updates"]').exists()).toBe(
      true
    )
  })

  it('checks for updates afresh each time it opens, not showing an old outcome', async () => {
    const wrapper = render()

    await wrapper.setProps({ open: false })

    expect(wrapper.text()).not.toContain('Version')
  })

  it('[SYNC-G-1009] says when everything is saved', () => {
    expect(render().text()).toContain(
      'All changes are saved, and everything is downloaded.'
    )
  })

  it('[SYNC-G-1009] says when other workspaces are still on their way', async () => {
    status.everythingSaved = false
    status.stillDownloading = true
    const panel = render()

    expect(panel.get('[role="status"]').text()).toBe(
      'Not everything is downloaded yet.'
    )

    status.everythingSaved = true
    status.stillDownloading = false
    await flushPromises()
    expect(panel.get('[role="status"]').text()).toContain(
      'everything is downloaded'
    )
  })

  it('[SYNC-G-1003] lists pending changes in words, marking stuck ones', () => {
    status.everythingSaved = false
    queue.pendingList = [
      {
        id: 'a',
        label: 'task item',
        method: 'POST',
        state: 'queued',
        stuck: false,
        held: false,
      },
      {
        id: 'b',
        label: 'event',
        method: 'PUT',
        state: 'sent',
        stuck: true,
        held: false,
      },
    ]

    const text = render().text()

    expect(text).toContain('New task item')
    expect(text).toContain('Changed event')
    expect(text).toContain('still trying')
  })

  it('[SYNC-G-508] says when a change is not certain yet', () => {
    status.everythingSaved = false
    queue.pendingList = [
      {
        id: 'c',
        label: 'chore assignment',
        method: 'POST',
        state: 'queued',
        stuck: false,
        held: false,
        contested: true,
      },
    ]

    expect(render().text()).toContain('not certain until saved')
  })

  it('[SYNC-G-601] [SYNC-G-1003] shows a failed change with its reason, and acts on it', async () => {
    status.everythingSaved = false
    queue.rejections = [
      {
        id: 'r',
        label: 'expense',
        reason: 'Amount is too large',
        method: 'POST',
        path: '/x',
        rejectedAt: 1,
      },
    ]
    const wrapper = render()

    expect(wrapper.text()).toContain("New expense couldn't be saved")
    expect(wrapper.text()).toContain('Amount is too large')
    await wrapper.get('[data-testid="retry-rejection"]').trigger('click')
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ id: 'r' }))
    await wrapper.get('[data-testid="dismiss-rejection"]').trigger('click')
    expect(queue.acknowledgeRejection).toHaveBeenCalledWith('r')
  })

  it('offers no retry of a failed change made old by a later one', () => {
    superseded.mockReturnValue(true)
    queue.rejections = [
      {
        id: 'r',
        label: 'task item',
        reason: 'No',
        method: 'PUT',
        path: '/x',
        rejectedAt: 1,
      },
    ]

    const wrapper = render()

    expect(wrapper.find('[data-testid="retry-rejection"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dismiss-rejection"]').exists()).toBe(
      true
    )
  })

  it('[SYNC-G-1002] offers to retry the connection when it is down', async () => {
    status.connection = 'offline'
    status.everythingSaved = false
    const wrapper = render()

    expect(wrapper.text()).toContain('Offline')
    await wrapper.get('[data-testid="retry-connection"]').trigger('click')
    expect(status.retryNow).toHaveBeenCalled()
  })

  it('[SYNC-G-1007] shows how far a flush has got', () => {
    status.everythingSaved = false
    queue.progress = { total: 5, done: 2 }

    expect(render().text()).toContain('Sending 3 of 5')
  })

  it('[SYNC-G-804] offers a repair, saying what happens to unsaved changes', async () => {
    const wrapper = render()

    expect(wrapper.text()).toContain('Changes that are not saved yet are kept')
    await wrapper.get('[data-testid="repair"]').trigger('click')
    expect(status.repair).toHaveBeenCalled()
  })

  // Offline it would empty the cache with nothing to rebuild it from
  it('holds the repair while offline', async () => {
    status.connection = 'offline'
    status.repair.mockClear()
    const wrapper = render()

    await wrapper.get('[data-testid="repair"]').trigger('click')

    expect(status.repair).not.toHaveBeenCalled()
  })

  it('[SYNC-G-1105] copies diagnostics for a bug report', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = render()

    await wrapper.get('[data-testid="copy-diagnostics"]').trigger('click')

    expect(writeText).toHaveBeenCalledWith(
      JSON.stringify({ connection: 'connected' }, null, 2)
    )
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-1105] says when the diagnostics could not be copied', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException('Denied', 'NotAllowedError')
        }),
      },
    })
    const wrapper = render()

    await wrapper.get('[data-testid="copy-diagnostics"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="copy-diagnostics"]').text()).toBe(
      "Couldn't copy"
    )
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-1105] says it copied only for a moment', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn(async () => {}) },
    })
    const wrapper = render()

    await wrapper.get('[data-testid="copy-diagnostics"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="copy-diagnostics"]').text()).toBe(
      'Copied'
    )
    await vi.advanceTimersByTimeAsync(3000)

    expect(wrapper.get('[data-testid="copy-diagnostics"]').text()).toBe(
      'Copy diagnostics'
    )
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-1105] shows what the diagnostics include, and sends them nowhere', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn(async () => {}) },
    })
    const wrapper = render()

    const preview = wrapper.get('[data-testid="diagnostics-preview"]')
    expect(preview.text()).toContain(
      JSON.stringify({ connection: 'connected' }, null, 2)
    )
    await wrapper.get('[data-testid="copy-diagnostics"]').trigger('click')
    expect(fetch).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-105] warns when offline changes may not be kept', () => {
    status.storageAtRisk = true

    expect(render().text()).toContain('may not keep changes made offline')
    status.storageAtRisk = false
  })

  it('[SYNC-G-1005] says when what is shown may be out of date', () => {
    status.possiblyOutOfDate = true

    expect(render().text()).toContain('may be out of date')
  })
})
