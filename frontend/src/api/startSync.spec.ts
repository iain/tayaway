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
import { rawApi } from '@/api/client'
import { poolPersistence } from '@/api/poolPersistence'
import { updateRequired } from '@/api/updateRequired'
import { useAuthStore } from '@/stores/auth'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useWebSocketStore } from '@/stores/websocket'
import { countSessionEnd } from '@/api/signIns'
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

  it("[SYNC-G-901] keeps other tabs' outcomes from before it reads the cache", async () => {
    const keep = vi.spyOn(useCommandQueueStore(), 'holdOutcomes')
    vi.spyOn(useWebSocketStore(), 'connect').mockResolvedValue()
    const load = vi.spyOn(poolPersistence, 'loadFromCache').mockResolvedValue()

    void startSync()
    await vi.advanceTimersByTimeAsync(0)

    expect(keep).toHaveBeenCalledBefore(load)
  })

  it('connects as soon as the cache has loaded', async () => {
    vi.spyOn(poolPersistence, 'loadFromCache').mockResolvedValue()
    const connect = vi.spyOn(useWebSocketStore(), 'connect').mockResolvedValue()

    void startSync()
    await vi.advanceTimersByTimeAsync(0)

    expect(connect).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-802] does not connect when told to update while the cache loads', async () => {
    let finishLoading!: () => void
    vi.spyOn(poolPersistence, 'loadFromCache').mockReturnValue(
      new Promise((resolve) => (finishLoading = resolve))
    )
    const post = vi
      .spyOn(rawApi, 'post')
      .mockRejectedValue({ status: 426, message: 'Upgrade Required' })
    useAuthStore().account = {
      id: 'user-1',
      email: 'user@example.com',
      name: 'Test User',
      phoneNumber: null,
      birthday: null,
      locationName: null,
      latitude: null,
      longitude: null,
      iban: null,
      ibanHolderName: null,
      timezone: null,
    }
    onTestFinished(() => {
      useWebSocketStore().disconnect()
      updateRequired.value = false
    })

    void startSync()
    updateRequired.value = true
    finishLoading()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(post).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] stops when the session ends while the cache loads', async () => {
    let finishLoading!: () => void
    vi.spyOn(poolPersistence, 'loadFromCache').mockReturnValue(
      new Promise((resolve) => (finishLoading = resolve))
    )
    const connect = vi.spyOn(useWebSocketStore(), 'connect').mockResolvedValue()

    void startSync()
    countSessionEnd()
    finishLoading()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(poolPersistence.startPersisting).not.toHaveBeenCalled()
    expect(useCommandQueueStore().initialize).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })
})
