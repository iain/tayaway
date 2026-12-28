import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { claimStorage } from '@/api/storageOwner'
import { endpointToForget, stopPushHere } from './browserPush'

describe('the push of this browser', () => {
  const unsubscribe = vi.fn(async () => true)
  const close = vi.fn()
  const getSubscription = vi.fn()
  const getNotifications = vi.fn()

  beforeEach(() => {
    localStorage.clear()
    unsubscribe.mockReset().mockResolvedValue(true)
    close.mockReset()
    getSubscription
      .mockReset()
      .mockResolvedValue({ endpoint: 'https://push.example/1', unsubscribe })
    getNotifications.mockReset().mockResolvedValue([{ close }, { close }])
    const registration = { pushManager: { getSubscription }, getNotifications }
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

  it('takes away what is shown also when push does not stop', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
    unsubscribe.mockRejectedValueOnce(new Error('No'))

    await stopPushHere()

    expect(warn).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('takes away what arrives until push has stopped', async () => {
    unsubscribe.mockImplementationOnce(async () => {
      getNotifications.mockResolvedValue([{ close }, { close }, { close }])
      return true
    })

    await stopPushHere()

    expect(close).toHaveBeenCalledTimes(3)
  })

  it('stops push also when the browser does not say what is shown', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
    getNotifications.mockRejectedValueOnce(new Error('No'))

    await stopPushHere()

    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('does not hold up signing out for a browser that takes too long', async () => {
    vi.useFakeTimers()
    unsubscribe.mockReturnValueOnce(new Promise(() => {}))
    const done = vi.fn()

    void stopPushHere().then(done)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(done).toHaveBeenCalledOnce()
  })
})
