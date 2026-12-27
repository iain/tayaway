import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rawApi } from '@/api/client'
import { isPushOn, renewPushSubscription } from '@/api/pushSubscription'

vi.mock('@/api/client', () => ({
  rawApi: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

const OLD_KEY = 'AAAA'
const NEW_KEY = 'BBBB'

function bytes(key: string): ArrayBuffer {
  return Uint8Array.from(atob(key), (char) => char.charCodeAt(0)).buffer
}

describe('renewPushSubscription', () => {
  // What the browser has, as its push manager would hand it out
  let current: PushSubscription | null
  const subscribe = vi.fn()

  function subscription(
    endpoint: string,
    key: string | null
  ): PushSubscription {
    return {
      endpoint,
      options: { applicationServerKey: key && bytes(key) },
      getKey: () => bytes('CCCC'),
      unsubscribe: async () => {
        current = null
        return true
      },
    } as unknown as PushSubscription
  }

  beforeEach(() => {
    localStorage.clear()
    current = subscription('https://push.example/old', OLD_KEY)
    subscribe.mockReset().mockImplementation(async () => {
      current = subscription('https://push.example/new', NEW_KEY)
      return current
    })
    const pushManager = { getSubscription: async () => current, subscribe }
    vi.stubGlobal('navigator', {
      serviceWorker: { ready: Promise.resolve({ pushManager }) },
    })
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted' })
    vi.mocked(rawApi.get)
      .mockReset()
      .mockResolvedValue({ data: { vapidPublicKey: NEW_KEY } } as never)
    vi.mocked(rawApi.put)
      .mockReset()
      .mockResolvedValue({ data: { ok: true } } as never)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function expectReplaced(): void {
    expect(rawApi.put).toHaveBeenLastCalledWith(
      '/notifications/push-subscriptions',
      {
        replaces: 'https://push.example/old',
        endpoint: 'https://push.example/new',
        p256dhKey: 'CCCC',
        authKey: 'CCCC',
      },
      { silent: true }
    )
  }

  it('replaces a subscription made for another key', async () => {
    await renewPushSubscription()

    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: bytes(NEW_KEY),
    })
    expectReplaced()
    expect(await isPushOn()).toBe(true)
  })

  it('leaves one made for the current key', async () => {
    current = subscription('https://push.example/new', NEW_KEY)

    await renewPushSubscription()

    expect(subscribe).not.toHaveBeenCalled()
    expect(rawApi.put).not.toHaveBeenCalled()
  })

  it('leaves one whose key the browser doesn’t tell', async () => {
    current = subscription('https://push.example/old', null)

    await renewPushSubscription()

    expect(subscribe).not.toHaveBeenCalled()
  })

  it('asks nothing of the server when push is off', async () => {
    current = null

    await renewPushSubscription()

    expect(rawApi.get).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('does nothing without permission', async () => {
    vi.stubGlobal('Notification', { permission: 'default' })

    await renewPushSubscription()

    expect(subscribe).not.toHaveBeenCalled()
  })

  it('leaves the subscription when the current key can’t be fetched', async () => {
    vi.mocked(rawApi.get).mockRejectedValue(new TypeError('Failed to fetch'))

    await renewPushSubscription()

    expect(await isPushOn()).toBe(true)
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('shows push as off when the browser refuses, and tries again at the next start', async () => {
    subscribe.mockRejectedValueOnce(new Error('NotAllowedError'))
    await renewPushSubscription()
    expect(await isPushOn()).toBe(false)

    await renewPushSubscription()

    expectReplaced()
    expect(await isPushOn()).toBe(true)
  })

  it('tells the server at the next start when it couldn’t be reached', async () => {
    vi.mocked(rawApi.put).mockRejectedValueOnce(
      new TypeError('Failed to fetch')
    )
    await renewPushSubscription()
    expect(await isPushOn()).toBe(false)

    await renewPushSubscription()

    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(rawApi.put).toHaveBeenCalledTimes(2)
    expectReplaced()
    expect(await isPushOn()).toBe(true)
  })

  it('turns push off when the server refuses, as for one another user turned on', async () => {
    vi.mocked(rawApi.put).mockRejectedValue(
      Object.assign(new Error('Not found'), { status: 404 })
    )

    await renewPushSubscription()

    expect(current).toBeNull()
    await renewPushSubscription()
    expect(subscribe).toHaveBeenCalledTimes(1)
  })
})
