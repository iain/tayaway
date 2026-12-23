import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Module state (the one-shot `handling` latch and the reactive flag), so
// each test re-imports a fresh copy via vi.resetModules().

const mockForceUpdateNow = vi.fn()
vi.mock('@/api/autoUpdate', () => ({
  forceUpdateNow: mockForceUpdateNow,
}))

const mockCheckForServiceWorkerUpdate = vi.fn()
vi.mock('@/api/swUpdate', () => ({
  checkForServiceWorkerUpdate: mockCheckForServiceWorkerUpdate,
}))

const mockDisconnect = vi.fn()
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: vi.fn(() => ({ disconnect: mockDisconnect })),
}))

async function importModule() {
  return await import('./updateRequired')
}

describe('handleUpdateRequired', () => {
  beforeEach(() => {
    vi.resetModules()
    mockForceUpdateNow.mockReset()
    mockCheckForServiceWorkerUpdate.mockReset()
    mockDisconnect.mockReset()
    vi.useFakeTimers()
    vi.spyOn(window, 'addEventListener')
  })

  // The flow never stops checking, so its listeners and timers would react
  // in the next test too
  afterEach(() => {
    for (const [type, listener] of vi.mocked(window.addEventListener).mock
      .calls) {
      window.removeEventListener(type, listener)
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('[SYNC-G-802] raises the blocking update-required flag', async () => {
    const { handleUpdateRequired, updateRequired } = await importModule()
    expect(updateRequired.value).toBe(false)

    await handleUpdateRequired()

    expect(updateRequired.value).toBe(true)
  })

  it('[SYNC-G-1108] stops the WebSocket so reconnects cannot loop against the gate', async () => {
    const { handleUpdateRequired } = await importModule()

    await handleUpdateRequired()

    expect(mockDisconnect).toHaveBeenCalledOnce()
  })

  it('force-applies any waiting SW update and checks for a new one', async () => {
    const { handleUpdateRequired } = await importModule()

    await handleUpdateRequired()

    expect(mockForceUpdateNow).toHaveBeenCalledOnce()
    expect(mockCheckForServiceWorkerUpdate).toHaveBeenCalledOnce()
  })

  it('runs the flow only once no matter how many 426s arrive', async () => {
    const { handleUpdateRequired, updateRequired } = await importModule()

    await Promise.all([
      handleUpdateRequired(),
      handleUpdateRequired(),
      handleUpdateRequired(),
    ])

    expect(updateRequired.value).toBe(true)
    expect(mockDisconnect).toHaveBeenCalledOnce()
    expect(mockForceUpdateNow).toHaveBeenCalledOnce()
    expect(mockCheckForServiceWorkerUpdate).toHaveBeenCalledOnce()
  })

  it('checks again when the network returns', async () => {
    const { handleUpdateRequired } = await importModule()
    await handleUpdateRequired()

    window.dispatchEvent(new Event('online'))

    expect(mockCheckForServiceWorkerUpdate).toHaveBeenCalledTimes(2)
  })

  it('keeps checking, as a check or a download can fail while online', async () => {
    const { handleUpdateRequired } = await importModule()
    await handleUpdateRequired()

    vi.advanceTimersByTime(90_000)

    expect(mockCheckForServiceWorkerUpdate).toHaveBeenCalledTimes(4)
  })
})
