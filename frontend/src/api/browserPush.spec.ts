import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { claimStorage } from '@/api/storageOwner'
import { endpointToForget, stopPushHere } from './browserPush'

describe('the push of this browser', () => {
  const unsubscribe = vi.fn(async () => true)
  const close = vi.fn()
  const getSubscription = vi.fn()

  beforeEach(() => {
    localStorage.clear()
    unsubscribe.mockReset().mockResolvedValue(true)
    close.mockReset()
    getSubscription
      .mockReset()
      .mockResolvedValue({ endpoint: 'https://push.example/1', unsubscribe })
    const registration = {
      pushManager: { getSubscription },
      getNotifications: async () => [{ close }, { close }],
    }
    vi.stubGlobal('navigator', {
      serviceWorker: { getRegistration: async () => registration },
    })
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('has an endpoint for the server to forget', async () => {
    expect(await endpointToForget()).toBe('https://push.example/1')
  })

  it('has none when push is off, or when the browser has no push', async () => {
    getSubscription.mockResolvedValue(null)
    expect(await endpointToForget()).toBeUndefined()

    vi.stubGlobal('navigator', {})
    expect(await endpointToForget()).toBeUndefined()
  })

  it('does not wait long for a browser that does not answer', async () => {
    vi.useFakeTimers()
    getSubscription.mockReturnValue(new Promise(() => {}))

    const endpoint = endpointToForget()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(await endpoint).toBeUndefined()
  })

  it('stops, and takes away what it has shown', async () => {
    await stopPushHere()

    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('leaves the push of whoever signed in meanwhile alone', async () => {
    let answer: (subscription: unknown) => void = () => {}
    getSubscription.mockReturnValue(
      new Promise((resolve) => (answer = resolve))
    )

    const stopped = stopPushHere()
    await flushPromises()
    claimStorage('user-2')
    answer({ unsubscribe })
    await stopped

    expect(unsubscribe).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it('only logs it when the browser refuses', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
    unsubscribe.mockRejectedValueOnce(new Error('No'))

    await stopPushHere()

    expect(warn).toHaveBeenCalledOnce()
  })
})
