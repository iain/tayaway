import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import { rawApi } from '@/api/client'
import { countSignIn } from '@/api/signIns'
import {
  checkPush,
  pushOn,
  testPush,
  turnPushOff,
  turnPushOn,
} from '@/api/pushSubscription'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  rawApi: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

const OLD_KEY = 'AAAA'
const NEW_KEY = 'BBBB'
const OLD = 'https://push.example/old'

function bytes(key: string): ArrayBuffer {
  return Uint8Array.from(atob(key), (char) => char.charCodeAt(0)).buffer
}

describe('push subscription', () => {
  // What the browser has, as its push manager would hand it out
  let current: PushSubscription | null
  let serverKey: string
  // Whose endpoint each is, as the server has them
  let registered: Map<string, string>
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

  function signIn(id: string): void {
    useAuthStore().account = { id } as never
  }

  function me(): string {
    return useAuthStore().currentUserId!
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    signIn('user-1')
    pushOn.value = null
    serverKey = NEW_KEY
    registered = new Map([[OLD, 'user-1']])
    current = subscription(OLD, OLD_KEY)

    let made = 0
    subscribe.mockReset().mockImplementation(async () => {
      made += 1
      current = subscription(`https://push.example/new-${made}`, serverKey)
      return current
    })
    const pushManager = { getSubscription: async () => current, subscribe }
    vi.stubGlobal('navigator', {
      serviceWorker: {
        ready: Promise.resolve({ pushManager }),
        getRegistration: async () => ({ pushManager, active: {} }),
      },
    })
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted' })

    vi.mocked(rawApi.get)
      .mockReset()
      .mockImplementation(async (path) => {
        const endpoint = new URL(path, 'https://x').searchParams.get('endpoint')
        return {
          data: {
            vapidPublicKey: serverKey,
            registered: registered.get(endpoint!) === me(),
          },
        } as never
      })
    vi.mocked(rawApi.post)
      .mockReset()
      .mockImplementation(async (_path, body) => {
        const { endpoint, replaces } = body as {
          endpoint: string
          replaces: string[]
        }
        replaces.forEach((replaced) => registered.delete(replaced))
        registered.set(endpoint, me())
        return { data: { ok: true } } as never
      })
    vi.mocked(rawApi.delete)
      .mockReset()
      .mockResolvedValue({} as never)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function offline(): Error {
    return new TypeError('Failed to fetch')
  }

  it('replaces a subscription made for another key', async () => {
    await checkPush()

    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: bytes(NEW_KEY),
    })
    expect([...registered]).toEqual([['https://push.example/new-1', 'user-1']])
    expect(pushOn.value).toBe(true)
  })

  it('leaves one that works', async () => {
    serverKey = OLD_KEY

    await checkPush()

    expect(subscribe).not.toHaveBeenCalled()
    expect(rawApi.post).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(true)
  })

  it('leaves one whose key the browser doesn’t tell', async () => {
    current = subscription(OLD, null)

    await checkPush()

    expect(subscribe).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(true)
  })

  it('stops the push of whoever was signed in before', async () => {
    signIn('user-2')

    await checkPush()

    expect(current).toBeNull()
    expect(subscribe).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(false)
  })

  it('leaves the subscription when an older server doesn’t say whose it is', async () => {
    vi.mocked(rawApi.get).mockResolvedValue({
      data: { vapidPublicKey: NEW_KEY },
    } as never)

    await checkPush()

    expect(current?.endpoint).toBe(OLD)
    expect(subscribe).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(true)
  })

  it('changes nothing once someone else has signed in', async () => {
    let answer!: (response: never) => void
    vi.mocked(rawApi.get).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    const checked = checkPush()
    await flushPromises()

    countSignIn()
    signIn('user-2')
    answer({
      data: { vapidPublicKey: NEW_KEY, registered: true },
    } as never)
    await checked

    expect(current?.endpoint).toBe(OLD)
    expect(rawApi.post).not.toHaveBeenCalled()
    expect(pushOn.value).toBeNull()
  })

  it('doesn’t register for someone else who signed in while subscribing', async () => {
    subscribe.mockImplementationOnce(async () => {
      countSignIn()
      signIn('user-2')
      return subscription('https://push.example/new-1', NEW_KEY)
    })

    await checkPush()

    expect(rawApi.post).not.toHaveBeenCalled()
  })

  it('is off without a service worker, without waiting for one', async () => {
    vi.stubGlobal('navigator', {
      serviceWorker: {
        ready: new Promise(() => {}),
        getRegistration: async () => undefined,
      },
    })

    await checkPush()

    expect(pushOn.value).toBe(false)
  })

  it('asks nothing of the server when push is off', async () => {
    current = null

    await checkPush()

    expect(rawApi.get).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(false)
  })

  it('goes by what the browser has when the server can’t be reached', async () => {
    vi.mocked(rawApi.get).mockRejectedValue(offline())

    await checkPush()

    expect(subscribe).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(true)
  })

  it('says push is off when the browser refuses, and tries again at the next check', async () => {
    subscribe.mockRejectedValueOnce(new Error('NotAllowedError'))
    await checkPush()
    expect(pushOn.value).toBe(false)

    await checkPush()

    expect([...registered.keys()]).toEqual(['https://push.example/new-1'])
    expect(pushOn.value).toBe(true)
  })

  it.each([
    ['couldn’t be reached', offline()],
    ['ended the session', Object.assign(new Error('No'), { status: 401 })],
  ])(
    'registers at the next check when the server %s',
    async (_reason, error) => {
      vi.mocked(rawApi.post).mockRejectedValueOnce(error)
      await checkPush()
      expect(pushOn.value).toBe(false)

      await checkPush()

      expect(subscribe).toHaveBeenCalledTimes(1)
      expect([...registered.keys()]).toEqual(['https://push.example/new-1'])
      expect(pushOn.value).toBe(true)
    }
  )

  it('replaces them all when the key changes again before the server heard', async () => {
    vi.mocked(rawApi.post).mockRejectedValueOnce(offline())
    await checkPush()
    registered.set('https://push.example/new-1', 'user-1')
    serverKey = 'DDDD'

    await checkPush()

    expect([...registered.keys()]).toEqual(['https://push.example/new-2'])
  })

  it('doesn’t finish for another user what the one before wanted', async () => {
    vi.mocked(rawApi.post).mockRejectedValueOnce(offline())
    await checkPush()
    signIn('user-2')

    await checkPush()

    expect(rawApi.post).toHaveBeenCalledTimes(1)
    expect(pushOn.value).toBe(false)
  })

  it('turns push on with a new subscription', async () => {
    await turnPushOn()

    expect([...registered.keys()]).toEqual(['https://push.example/new-1'])
    expect(pushOn.value).toBe(true)
  })

  it('finishes turning push on at the next check', async () => {
    current = null
    vi.mocked(rawApi.post).mockRejectedValueOnce(offline())
    await expect(turnPushOn()).rejects.toThrow('Failed to fetch')

    await checkPush()

    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(pushOn.value).toBe(true)
  })

  it('stays off once turned off', async () => {
    await turnPushOff()
    await checkPush()

    expect(rawApi.delete).toHaveBeenCalledWith(
      `/notifications/push-subscriptions?endpoint=${encodeURIComponent(OLD)}`,
      { silent: true }
    )
    expect(subscribe).not.toHaveBeenCalled()
    expect(pushOn.value).toBe(false)
  })

  it('tests the push of this device', async () => {
    vi.mocked(rawApi.post).mockResolvedValueOnce({} as never)

    await testPush()

    expect(rawApi.post).toHaveBeenCalledExactlyOnceWith(
      '/notifications/push-subscriptions/test',
      { endpoint: OLD },
      { silent: true }
    )
  })

  it('finds out whether push is still on when the test fails', async () => {
    pushOn.value = true
    vi.mocked(rawApi.post).mockImplementationOnce(async () => {
      registered.delete(OLD)
      throw { message: 'It was expired.', status: 400 }
    })

    await expect(testPush()).rejects.toMatchObject({
      message: 'It was expired.',
    })

    await vi.waitFor(() => expect(pushOn.value).toBe(false))
  })

  it('tells that the test failed without waiting for that', async () => {
    vi.mocked(rawApi.post).mockRejectedValueOnce(offline())
    vi.mocked(rawApi.get).mockReturnValueOnce(new Promise(() => {}))

    await expect(testPush()).rejects.toThrow('Failed to fetch')
  })
})
