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
import { handleUpdateRequired, updateRequired } from '@/api/updateRequired'
import { useAuthStore } from '@/stores/auth'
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

  it('[SYNC-G-802] does not contact the server when told to update while the cache loads', async () => {
    let finishLoading!: () => void
    vi.spyOn(poolPersistence, 'loadFromCache').mockReturnValue(
      new Promise((resolve) => (finishLoading = resolve))
    )
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const post = vi
      .spyOn(rawApi, 'post')
      .mockRejectedValue({ status: 426, message: 'Upgrade Required' })
    useAuthStore().user = {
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
    await handleUpdateRequired()
    finishLoading()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(post).not.toHaveBeenCalled()
  })
})
