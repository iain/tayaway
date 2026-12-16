import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { poolPersistence } from '@/api/poolPersistence'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useWebSocketStore } from '@/stores/websocket'
import { startSync } from '@/api/startSync'

describe('startSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    vi.spyOn(poolPersistence, 'startPersisting').mockImplementation(() => {})
    vi.spyOn(useCommandQueueStore(), 'initialize').mockResolvedValue()
    vi.spyOn(useSyncStatusStore(), 'checkStorage').mockResolvedValue()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('[SYNC-G-201] connects without the cache when storage takes longer than its budget', async () => {
    vi.spyOn(poolPersistence, 'loadFromCache').mockReturnValue(
      new Promise(() => {})
    )
    const connect = vi.spyOn(useWebSocketStore(), 'connect').mockResolvedValue()

    void startSync()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(connect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(connect).toHaveBeenCalledOnce()
  })

  it('connects as soon as the cache has loaded', async () => {
    vi.spyOn(poolPersistence, 'loadFromCache').mockResolvedValue()
    const connect = vi.spyOn(useWebSocketStore(), 'connect').mockResolvedValue()

    void startSync()
    await vi.advanceTimersByTimeAsync(0)

    expect(connect).toHaveBeenCalledOnce()
  })
})
