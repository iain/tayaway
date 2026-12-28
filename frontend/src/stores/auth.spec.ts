import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  onTestFinished,
  vi,
} from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { BEING_CLEARED, STORAGE_NAMES } from '@/api/storageNames'

const mockStopPersisting = vi.fn()
const mockStartPersisting = vi.fn()
vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: {
    loadFromCache: vi.fn(),
    startPersisting: mockStartPersisting,
    stopPersisting: mockStopPersisting,
  },
}))

const mockRestartPage = vi.hoisted(() => vi.fn())
const mockRestartAtHome = vi.hoisted(() => vi.fn())
vi.mock('@/api/restartPage', () => ({
  restartPage: mockRestartPage,
  restartAtHome: mockRestartAtHome,
}))

const queueMocks = vi.hoisted(() => ({
  clientId: vi.fn(async (): Promise<string | undefined> => undefined),
  initialize: vi.fn(),
  sendEverythingNow: vi.fn(async () => {}),
  storedCount: vi.fn(async () => 0),
  storedRejectionCount: vi.fn(async () => 0),
  storedCommandIds: vi.fn(async (): Promise<string[]> => []),
}))

const notificationMocks = vi.hoisted(() => ({
  showError: vi.fn(),
}))

vi.mock('./notifications', () => ({
  useNotificationsStore: () => notificationMocks,
}))

// Stub out stores that auth.ts imports but are irrelevant to initialize()
vi.mock('./commandQueue', () => ({
  useCommandQueueStore: vi.fn(() => ({
    enqueue: vi.fn(),
    reset: vi.fn(),
    pendingCount: 0,
    pendingList: [],
    sendEverythingNow: queueMocks.sendEverythingNow,
    initialize: queueMocks.initialize,
    storedCount: queueMocks.storedCount,
    storedRejectionCount: queueMocks.storedRejectionCount,
    clientId: queueMocks.clientId,
    storedCommandIds: queueMocks.storedCommandIds,
  })),
}))

vi.mock('./objectPool', () => ({
  useObjectPoolStore: vi.fn(() => ({
    importObjects: vi.fn(),
    remove: vi.fn(),
    findBy: vi.fn(),
    get: vi.fn(),
    $reset: vi.fn(),
  })),
}))

const mockConnect = vi.hoisted(() => vi.fn())
vi.mock('./websocket', () => ({
  useWebSocketStore: vi.fn(() => ({
    connect: mockConnect,
    disconnect: vi.fn(),
    $reset: vi.fn(),
  })),
}))

const workspaces = vi.hoisted(() => ({
  linkedWorkspaceId: null as string | null,
  openFromLink: vi.fn(async () => {}),
  $reset: vi.fn(() => {
    workspaces.linkedWorkspaceId = null
  }),
}))

vi.mock('./workspace', () => ({
  useWorkspaceStore: () => workspaces,
}))

vi.mock('@/api/poolDb', () => ({
  clearAll: vi.fn(),
}))

vi.mock('@/composables/useMutation', () => ({
  useMutation: vi.fn(() => ({
    mutate: vi.fn(async () => ({ queued: false })),
    update: vi.fn(async () => ({ queued: false })),
  })),
}))

const updateRequiredMocks = vi.hoisted(() => ({
  handleUpdateRequired: vi.fn(),
}))

vi.mock('@/api/updateRequired', () => ({
  handleUpdateRequired: updateRequiredMocks.handleUpdateRequired,
}))

// Cache key and TTL must match the constants in auth.ts
const AUTH_USER_KEY = 'tayaway_auth_user'
const LAST_USER_ID_KEY = 'tayaway_last_user_id'
const AUTH_USER_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

const CACHED_USER = {
  id: 'user-1',
  email: 'user@example.com',
  name: 'Test User',
  phoneNumber: null,
  birthday: null,
  locationName: null,
  latitude: null,
  longitude: null,
  iban: null,
}

/** Writes a valid new-format cache entry (with cachedAt timestamp). */
function seedCache(cachedAt = Date.now()) {
  localStorage.setItem(
    AUTH_USER_KEY,
    JSON.stringify({ user: { ...CACHED_USER, iban: null }, cachedAt })
  )
}

/** Writes the old flat-user format (no cachedAt), simulating a pre-TTL client. */
function seedLegacyCache() {
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(CACHED_USER))
}

/** Only the first request: the app keeps asking, also after the test. */
function failOnce(error: unknown) {
  vi.mocked(fetch)
    .mockRejectedValueOnce(error)
    .mockReturnValue(new Promise(() => {}))
}

describe('auth store – initialize() error handling', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
  })

  afterEach(() => {
    consoleSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('falls back to cached user silently on a TypeError (network error)', async () => {
    seedCache()
    failOnce(new TypeError('Failed to fetch'))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(consoleSpy).not.toHaveBeenCalled()
  })

  it('falls back to cached user silently on an AbortError (timeout)', async () => {
    seedCache()
    const abortError = new DOMException(
      'The operation was aborted.',
      'AbortError'
    )
    failOnce(abortError)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(consoleSpy).not.toHaveBeenCalled()
  })

  it('falls back to cached user AND logs on an unexpected error (programming bug)', async () => {
    seedCache()
    const bug = new ReferenceError('someUndefinedVariable is not defined')
    vi.mocked(fetch).mockRejectedValue(bug)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(consoleSpy).toHaveBeenCalledWith(
      '[auth] initialize() caught unexpected error:',
      bug
    )
  })

  it('falls back to null and logs when there is no cached user and an unexpected error occurs', async () => {
    // No cache seeded
    const bug = new Error('Odd data')
    vi.mocked(fetch).mockRejectedValue(bug)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(store.user).toBeNull()
    expect(consoleSpy).toHaveBeenCalledWith(
      '[auth] initialize() caught unexpected error:',
      bug
    )
  })

  it('asks again when a captive portal answers instead of the server', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('<html></html>', { status: 200 }))
      .mockResolvedValueOnce(Response.json({ user_id: 'user-1' }))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    const starting = store.initialize()
    await vi.runAllTimersAsync()
    await starting

    expect(store.user).toMatchObject({ id: 'user-1' })
    vi.useRealTimers()
  })

  it.each([200, 401, 403])(
    "[SYNC-G-108] doesn't take a captive portal's page with status %i for the end of the session",
    async (status) => {
      vi.mocked(fetch).mockResolvedValue(
        new Response('<html></html>', { status })
      )
      const { useAuthStore } = await import('./auth')
      const store = useAuthStore()
      store.account = CACHED_USER as never

      expect(await store.sessionHasEnded()).toBe(false)
    }
  )

  it('sets initialized = true even after an unexpected error', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error('boom'))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(store.initialized).toBe(true)
  })
})

describe('auth store – protocol version gate', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
    updateRequiredMocks.handleUpdateRequired.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // fetchMe uses a bare fetch (custom timeout + tri-state result), so it
  // must carry the version header itself — rawApi's plumbing doesn't apply.
  it('sends X-Client-Version on the /auth/me probe', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => CACHED_USER,
    } as unknown as Response)

    const { useAuthStore } = await import('./auth')
    await useAuthStore().initialize()

    const { PROTOCOL_VERSION } = await import('@/api/protocolVersion')
    expect(fetch).toHaveBeenCalledWith(
      '/api/auth/me',
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-Client-Version': String(PROTOCOL_VERSION),
        }),
      })
    )
  })

  it('switches into the update-required flow on 426 and keeps the cached session', async () => {
    seedCache()
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ error: 'Client update required' }, { status: 426 })
    )

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()
    // initialize() returned after the cache hit; let the background
    // validation settle before asserting on its outcome.
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(updateRequiredMocks.handleUpdateRequired).toHaveBeenCalledOnce()
    // Not logged out — the session is stale, not invalid; the overlay and
    // reload take it from here.
    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(localStorage.getItem(AUTH_USER_KEY)).not.toBeNull()
  })
})

describe('auth store – cached user TTL', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
  })

  afterEach(() => {
    consoleSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  it('uses a fresh cached user (within TTL) when the server is unreachable', async () => {
    seedCache(Date.now() - 60 * 60 * 1000) // 1 hour ago — well within 24h TTL
    failOnce(new TypeError('Failed to fetch'))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(store.user).toMatchObject({ id: 'user-1' })
  })

  it('treats an expired cached user (beyond TTL) as unauthenticated once the server answers, however long it was unreachable', async () => {
    seedCache(Date.now() - AUTH_USER_TTL_MS - 1000) // just over 24h ago
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    const initializing = store.initialize()
    await vi.runAllTimersAsync()
    await initializing
    vi.useRealTimers()

    expect(store.user).toBeNull()
    expect(localStorage.getItem(AUTH_USER_KEY)).toBeNull()
  })

  it('clears a legacy cache entry (no cachedAt) and treats user as unauthenticated once the server answers, however long it was unreachable', async () => {
    seedLegacyCache()
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    const initializing = store.initialize()
    await vi.runAllTimersAsync()
    await initializing
    vi.useRealTimers()

    expect(store.user).toBeNull()
    expect(localStorage.getItem(AUTH_USER_KEY)).toBeNull()
  })

  it('refreshes the cached timestamp on a successful /me response', async () => {
    const before = Date.now()
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => ({
        user_id: 'user-1',
        email: 'user@example.com',
        name: 'Test User',
        phoneNumber: null,
        birthday: null,
        locationName: null,
        latitude: null,
        longitude: null,
        iban: null,
      }),
    } as Response)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    const raw = localStorage.getItem(AUTH_USER_KEY)
    expect(raw).not.toBeNull()
    const entry = JSON.parse(raw!) as { cachedAt: number }
    expect(entry.cachedAt).toBeGreaterThanOrEqual(before)
  })
})

describe('auth store – logout()', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
    mockStopPersisting.mockClear()
    queueMocks.sendEverythingNow.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('calls stopPersisting() during logout', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => ({}),
    } as Response)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.logout()

    expect(mockStopPersisting).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-106] sends queued changes before signing out', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => ({}),
    } as Response)

    const { useAuthStore } = await import('./auth')
    await useAuthStore().logout()

    expect(queueMocks.sendEverythingNow).toHaveBeenCalledOnce()
  })

  it('tells the server which client signs out, so it can forget its mutation numbers', async () => {
    queueMocks.clientId.mockResolvedValueOnce('client-9')
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => ({}),
    } as Response)

    const { useAuthStore } = await import('./auth')
    await useAuthStore().logout()

    const [url, init] = vi.mocked(fetch).mock.calls[0]!
    expect(String(url)).toMatch(/\/auth\/logout$/)
    expect(init!.headers).toMatchObject({ 'Sync-Client-ID': 'client-9' })
  })

  describe('with push on in this browser', () => {
    const unsubscribe = vi.fn(async () => true)

    function withRegistration(getRegistration: () => Promise<unknown>): void {
      unsubscribe.mockClear()
      vi.stubGlobal('navigator', { serviceWorker: { getRegistration } })
      vi.stubGlobal('PushManager', class {})
      vi.stubGlobal('Notification', { permission: 'granted' })
    }

    function withSubscription(): void {
      const subscription = { endpoint: 'https://push.example/1', unsubscribe }
      withRegistration(async () => ({
        pushManager: { getSubscription: async () => subscription },
      }))
    }

    async function signOut(): Promise<unknown> {
      const { useAuthStore } = await import('./auth')
      await useAuthStore().logout()
      const [, init] = vi.mocked(fetch).mock.calls[0]!
      return JSON.parse(String(init!.body))
    }

    it('stops push, at the server and in the browser', async () => {
      withSubscription()
      vi.mocked(fetch).mockResolvedValue(Response.json({}))

      expect(await signOut()).toEqual({
        pushEndpoint: 'https://push.example/1',
      })

      expect(unsubscribe).toHaveBeenCalledOnce()
    })

    it('stops push in the browser when the session was gone already', async () => {
      withSubscription()
      vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 401 }))

      await signOut()

      expect(unsubscribe).toHaveBeenCalledOnce()
    })

    it('keeps push on while the user stays signed in', async () => {
      withSubscription()
      vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 503 }))

      await expect(signOut()).rejects.toThrow()

      expect(unsubscribe).not.toHaveBeenCalled()
    })

    it('signs out when the browser does not say whether push is on', async () => {
      vi.useFakeTimers()
      onTestFinished(() => void vi.useRealTimers())
      withRegistration(() => new Promise(() => {}))
      vi.mocked(fetch).mockResolvedValue(Response.json({}))

      const signedOut = signOut()
      await vi.runAllTimersAsync()

      expect(await signedOut).toEqual({})
    })

    it('signs out when the browser fails to stop push', async () => {
      withSubscription()
      unsubscribe.mockRejectedValueOnce(new Error('No'))
      vi.mocked(fetch).mockResolvedValue(Response.json({}))

      await signOut()

      expect(mockStopPersisting).toHaveBeenCalledOnce()
    })
  })

  it('[SYNC-G-106] starts the page again when the storage closes while signing out', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    mockRestartAtHome.mockClear()
    vi.mocked(fetch).mockResolvedValue(Response.json({}))
    const { clearAll } = await import('@/api/poolDb')
    vi.mocked(clearAll).mockRejectedValueOnce(new Error('Closed'))

    const { useAuthStore } = await import('./auth')
    await useAuthStore().logout()

    expect(mockRestartAtHome).toHaveBeenCalledOnce()
  })

  // What is unsent in it can't be counted, to ask about
  it('[SYNC-G-106] refuses to sign out while the queue is closed', async () => {
    const { queueClosed } = await import('@/api/storageClosed')
    queueClosed.value = true

    const { useAuthStore, StorageClosedError } = await import('./auth')

    await expect(
      useAuthStore().logout({ discardUnsent: true })
    ).rejects.toThrow(StorageClosedError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] refuses to sign out when the queue closes while changes are sent', async () => {
    const { queueClosed } = await import('@/api/storageClosed')
    queueMocks.sendEverythingNow.mockImplementationOnce(async () => {
      queueClosed.value = true
    })

    const { useAuthStore, StorageClosedError } = await import('./auth')

    await expect(useAuthStore().logout()).rejects.toThrow(StorageClosedError)
    // It would fail to read the closed queue
    expect(queueMocks.storedCount).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] refuses to sign out while changes are still unsent', async () => {
    queueMocks.storedCount.mockResolvedValueOnce(2)

    const { useAuthStore, UnsentChangesError } = await import('./auth')
    const store = useAuthStore()

    await expect(store.logout()).rejects.toEqual(new UnsentChangesError(2))
    expect(fetch).not.toHaveBeenCalled()
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  // Signing out deletes the report of it too
  it('[SYNC-G-106] refuses to sign out while a refused change is still listed', async () => {
    queueMocks.storedRejectionCount.mockResolvedValueOnce(1)
    queueMocks.storedCount.mockResolvedValueOnce(2)

    const { useAuthStore, UnsentChangesError } = await import('./auth')

    await expect(useAuthStore().logout()).rejects.toEqual(
      new UnsentChangesError(3)
    )
    expect(fetch).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] signs out and discards unsent changes once the user confirmed', async () => {
    queueMocks.storedCount.mockResolvedValue(2)
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      status: 200,
      json: async () => ({}),
    } as Response)

    const { useAuthStore } = await import('./auth')
    await useAuthStore().logout({ discardUnsent: true })

    expect(mockStopPersisting).toHaveBeenCalledOnce()
    queueMocks.storedCount.mockResolvedValue(0)
  })

  it('[SYNC-G-106] stays signed in, keeping everything, when the server never heard the sign-out', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))

    const { useAuthStore, SignOutFailedError } = await import('./auth')
    const store = useAuthStore()
    store.account = { id: 'u1', email: 'a@example.com', name: 'A' } as never

    await expect(store.logout({ discardUnsent: true })).rejects.toBeInstanceOf(
      SignOutFailedError
    )
    expect(mockStopPersisting).not.toHaveBeenCalled()
    expect(store.user).not.toBeNull()
  })

  it('[SYNC-G-106] stays signed in when the server fails the sign-out', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      headers: new Headers(),
      status: 503,
      statusText: 'Service Unavailable',
      json: async () => ({}),
    } as Response)

    const { useAuthStore, SignOutFailedError } = await import('./auth')
    const store = useAuthStore()

    await expect(store.logout()).rejects.toBeInstanceOf(SignOutFailedError)
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] signs out without a queue that cannot be read', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({}))
    const { queueClosed } = await import('@/api/storageClosed')
    queueClosed.value = true
    localStorage.setItem(LAST_USER_ID_KEY, 'u1')
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    store.account = { id: 'u1', email: 'a@example.com', name: 'A' } as never

    await store.signOutWithoutQueue()

    expect(queueMocks.sendEverythingNow).not.toHaveBeenCalled()
    expect(mockStopPersisting).toHaveBeenCalledOnce()
    expect(store.user).toBeNull()
  })

  it('[SYNC-G-106] only starts again when someone else signed in from another tab meanwhile', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'u2')
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    store.account = { id: 'u1', email: 'a@example.com', name: 'A' } as never

    await store.signOutWithoutQueue()

    expect(fetch).not.toHaveBeenCalled()
    expect(mockStopPersisting).not.toHaveBeenCalled()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('u2')
    expect(mockRestartPage).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-106] keeps a queue that cannot be read when the server never heard the sign-out', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'u1')
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    const { useAuthStore, SignOutFailedError } = await import('./auth')
    const store = useAuthStore()
    store.account = { id: 'u1', email: 'a@example.com', name: 'A' } as never

    await expect(store.signOutWithoutQueue()).rejects.toBeInstanceOf(
      SignOutFailedError
    )

    expect(mockStopPersisting).not.toHaveBeenCalled()
    expect(store.user).not.toBeNull()
  })

  it('[SYNC-G-106] finishes a sign-out the server carried out though its answer was lost', async () => {
    queueMocks.storedCommandIds.mockResolvedValue(['c1', 'c2'])
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    store.account = { id: 'u1', email: 'a@example.com', name: 'A' } as never
    await store.logout({ discardUnsent: true }).catch(() => {})

    const finished = await store.finishLostSignOut()

    expect(finished).toBe(true)
    expect(mockStopPersisting).toHaveBeenCalledOnce()
    expect(store.user).toBeNull()
    queueMocks.storedCommandIds.mockResolvedValue([])
  })

  it('[SYNC-G-103] leaves changes made after a lost sign-out to the session expiry', async () => {
    queueMocks.storedCommandIds.mockResolvedValue(['c1'])
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.logout({ discardUnsent: true }).catch(() => {})
    queueMocks.storedCommandIds.mockResolvedValue(['c1', 'c3'])

    const finished = await store.finishLostSignOut()

    expect(finished).toBe(false)
    expect(mockStopPersisting).not.toHaveBeenCalled()
    queueMocks.storedCommandIds.mockResolvedValue([])
  })

  it('has no sign-out to finish when none was lost', async () => {
    const { useAuthStore } = await import('./auth')

    expect(await useAuthStore().finishLostSignOut()).toBe(false)
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] forgets the cached user before the clean-up, which a reload can interrupt', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({}))
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    localStorage.setItem(AUTH_USER_KEY, 'cached')
    let cachedDuringCleanUp: string | null = 'not cleaned up'
    mockStopPersisting.mockImplementationOnce(() => {
      cachedDuringCleanUp = localStorage.getItem(AUTH_USER_KEY)
    })

    await store.logout()

    expect(cachedDuringCleanUp).toBeNull()
  })

  it('signs out locally when the server says the session is already gone', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 401 }))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.logout()

    expect(mockStopPersisting).toHaveBeenCalledOnce()
    expect(store.user).toBeNull()
  })
})

describe('auth store – verifyEmailChange()', () => {
  const OWNER = STORAGE_NAMES.queueOwnerKey

  function answerMe(me: () => Promise<Response>) {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/me')) {
        return me()
      } else {
        return Response.json({ message: 'Updated' })
      }
    })
  }

  async function signedInStore() {
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    store.account = { id: 'u1', email: 'old@example.com', name: 'A' } as never
    localStorage.setItem(OWNER, 'u1')
    return store
  }

  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.clear()
    mockStopPersisting.mockClear()
    notificationMocks.showError.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-108] signs out, keeping the queue, as the change ended every session', async () => {
    answerMe(async () => Response.json({ error: 'No' }, { status: 401 }))
    const store = await signedInStore()

    expect(await store.verifyEmailChange('token')).toBe('Updated')

    expect(store.user).toBeNull()
    expect(mockStopPersisting).toHaveBeenCalledOnce()
    expect(localStorage.getItem(OWNER)).toBe('u1')
    expect(notificationMocks.showError).not.toHaveBeenCalled()
  })

  it('still reports the change when signing out fails to clean up', async () => {
    answerMe(async () => Response.json({ error: 'No' }, { status: 401 }))
    const store = await signedInStore()
    localStorage.setItem(AUTH_USER_KEY, 'cached')
    mockStopPersisting.mockImplementationOnce(() => {
      throw new Error('storage is broken')
    })

    expect(await store.verifyEmailChange('token')).toBe('Updated')

    expect(store.user).toBeNull()
    expect(localStorage.getItem(AUTH_USER_KEY)).toBeNull()
  })

  it('[SYNC-G-106] finishes a sign-out whose answer was lost, queue included', async () => {
    const store = await signedInStore()
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    await store.logout({ discardUnsent: true }).catch(() => {})
    answerMe(async () => Response.json({ error: 'No' }, { status: 401 }))

    await store.verifyEmailChange('token')

    expect(store.user).toBeNull()
    expect(localStorage.getItem(OWNER)).toBeNull()
  })

  it('stays signed in when the link was for another account', async () => {
    answerMe(async () =>
      Response.json({ user_id: 'u1', email: 'old@example.com', name: 'B' })
    )
    const store = await signedInStore()

    await store.verifyEmailChange('token')

    expect(store.user?.name).toBe('B')
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  it("[SYNC-G-106] doesn't take on the user who signed in from another tab", async () => {
    answerMe(async () => Response.json({ user_id: 'u2', name: 'B' }))
    const store = await signedInStore()

    expect(await store.verifyEmailChange('token')).toBe('Updated')

    expect(store.user?.id).toBe('u1')
    expect(localStorage.getItem(OWNER)).toBe('u1')
  })

  it("still reports the change when this device can't store the user", async () => {
    answerMe(async () => Response.json({ user_id: 'u1', name: 'B' }))
    const store = await signedInStore()
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })

    expect(await store.verifyEmailChange('token')).toBe('Updated')
  })

  it('[SYNC-G-106] stays signed out when the user signs out before the answer', async () => {
    let answerQuestion!: (response: Response) => void
    answerMe(
      () =>
        new Promise((resolve) => {
          answerQuestion = resolve
        })
    )
    const store = await signedInStore()
    const verifying = store.verifyEmailChange('token')
    await vi.waitFor(() => expect(answerQuestion).toBeDefined())

    await store.logout()
    answerQuestion(Response.json({ user_id: 'u1', name: 'A' }))
    await verifying

    expect(store.user).toBeNull()
    expect(localStorage.getItem(OWNER)).toBeNull()
  })

  it('stays signed in when the server cannot say whether the session ended', async () => {
    answerMe(async () => {
      throw new TypeError('Failed to fetch')
    })
    const store = await signedInStore()

    await store.verifyEmailChange('token')

    expect(store.user).not.toBeNull()
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })
})

describe('auth store – initialize() with cached user (background validation)', () => {
  const mockRouterPush = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
    mockRouterPush.mockReset()

    // Stub the router so background validation can redirect without a real router
    vi.doMock('@/router', () => ({
      default: { push: mockRouterPush },
    }))

    // Stub handleSessionExpired to avoid needing full store setup
    vi.doMock('@/api/sessionExpired', () => ({
      handleSessionExpired: async () => {
        const { useAuthStore } = await import('./auth')
        useAuthStore().$reset()
        await mockRouterPush({
          name: 'login',
          query: { reason: 'session_revoked' },
        })
      },
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('@/router')
    vi.doUnmock('@/api/sessionExpired')
  })

  it('returns immediately from cache without awaiting the network', async () => {
    seedCache()
    // fetch never resolves — simulates an infinitely slow connection
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    // initialize() must resolve instantly even though fetch is pending
    await store.initialize()

    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(store.initialized).toBe(true)
    // fetch was called (background validation started) but we didn't wait for it
    expect(fetch).toHaveBeenCalledWith('/api/auth/me', expect.any(Object))
  })

  it('redirects to login when the background /me check returns 401', async () => {
    seedCache()
    let resolveFetch!: (value: Response) => void
    vi.mocked(fetch).mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    )

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    // Simulate server returning 401 after navigation has already rendered
    resolveFetch(Response.json({}, { status: 401 }))

    // Flush microtasks so the .then() chain inside checkSession runs
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.user).toBeNull()
    expect(localStorage.getItem(AUTH_USER_KEY)).toBeNull()
    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'login',
      query: { reason: 'session_revoked' },
    })
  })

  it('redirects to login when the background /me check returns 403', async () => {
    seedCache()
    let resolveFetch!: (value: Response) => void
    vi.mocked(fetch).mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    )

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    resolveFetch(Response.json({}, { status: 403 }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.user).toBeNull()
    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'login',
      query: { reason: 'session_revoked' },
    })
  })

  it('keeps cached user when background /me check fails with a network error', async () => {
    seedCache()
    let rejectFetch!: (reason: unknown) => void
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise<Response>((_resolve, reject) => {
        rejectFetch = reject
      })
    )
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    rejectFetch(new TypeError('Failed to fetch'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it('keeps cached user when background /me check returns 5xx', async () => {
    seedCache()
    let resolveFetch!: (value: Response) => void
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    )
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    resolveFetch({ ok: false, status: 503, headers: new Headers() } as Response)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(mockRouterPush).not.toHaveBeenCalled()
  })
})

describe('auth store – completeLogin() user switch', () => {
  // Key must match the constant in auth.ts

  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
    mockStopPersisting.mockClear()
    mockStartPersisting.mockClear()
    queueMocks.initialize.mockClear()
    notificationMocks.showError.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** Answers POST /auth/verify with 200 and GET /auth/me with `me`. */
  function stubLoginFetch(me: Record<string, unknown>) {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input)
      const body = url.includes('/auth/me') ? me : {}
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => body,
      } as Response
    })
  }

  const ME_USER_2 = {
    user_id: 'user-2',
    email: 'other@example.com',
    name: 'Other User',
  }

  it('tears down the previous user state when a different user logs in', async () => {
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    store.account = { ...CACHED_USER, ibanHolderName: null, timezone: null }

    await store.verifyToken('tok')

    expect(mockStopPersisting).toHaveBeenCalledOnce()
    expect(store.user).toMatchObject({ id: 'user-2' })
  })

  it('[SYNC-G-108] resumes the queue kept from an expired session', async () => {
    // After a reload the queue store starts empty; the rows are only in
    // IndexedDB, so signing in must read them back.
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    stubLoginFetch({
      user_id: 'user-1',
      email: 'user@example.com',
      name: 'Test User',
    })
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await store.verifyToken('tok')

    expect(queueMocks.initialize).toHaveBeenCalledOnce()
  })

  // The queue tells the connection its client id, and pulling again for
  // that would load everything twice
  it('connects once the queue has started', async () => {
    mockConnect.mockClear()
    queueMocks.initialize.mockImplementationOnce(async () => {
      await Promise.resolve()
      expect(mockConnect).not.toHaveBeenCalled()
    })
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await store.verifyToken('tok')

    expect(mockConnect).toHaveBeenCalledOnce()
  })

  it('connects even when the queue cannot start', async () => {
    mockConnect.mockClear()
    queueMocks.initialize.mockRejectedValueOnce(new Error('no storage'))
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await expect(store.verifyToken('tok')).rejects.toThrow('no storage')

    expect(mockConnect).toHaveBeenCalledOnce()
  })

  it('does not connect when the session ends while the queue starts', async () => {
    mockConnect.mockClear()
    const { countSessionEnd } = await import('@/api/signIns')
    queueMocks.initialize.mockImplementationOnce(async () => countSessionEnd())
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await store.verifyToken('tok')

    expect(mockConnect).not.toHaveBeenCalled()
  })

  it('[SYNC-G-103] reports the changes it discards when a different user signs in', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    queueMocks.storedCount.mockResolvedValueOnce(3)
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await store.verifyToken('tok')

    expect(notificationMocks.showError).toHaveBeenCalledWith(
      '3 unsent changes from the account previously signed in on this device were discarded.'
    )
  })

  it('keeps client state when the same user re-authenticates', async () => {
    stubLoginFetch({
      user_id: 'user-1',
      email: 'user@example.com',
      name: 'Test User',
    })
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    store.account = { ...CACHED_USER, ibanHolderName: null, timezone: null }

    await store.verifyToken('tok')

    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  it('tears down when a previous session left state behind but the auth cache expired', async () => {
    // The 24h auth-user cache is gone, but IndexedDB and the last-user
    // marker survive a TTL expiry — the marker must trigger the teardown.
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await store.verifyToken('tok')

    expect(mockStopPersisting).toHaveBeenCalledOnce()
  })

  it('starts pool persistence and records the user id on login', async () => {
    stubLoginFetch(ME_USER_2)
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    await store.verifyToken('tok')

    expect(mockStartPersisting).toHaveBeenCalled()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-2')
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })
})

// A first launch has nothing cached, so the app can't start until the
// server says who the user is: a lost answer must not decide it
describe('auth store – initialize() without a usable cached user', () => {
  const ME = {
    ok: true,
    headers: new Headers(),
    status: 200,
    json: async () => ({
      user_id: 'user-1',
      email: 'user@example.com',
      name: 'Test User',
    }),
  } as Response

  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('asks the server once for calls made at the same time', async () => {
    vi.mocked(fetch).mockResolvedValue(ME)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await Promise.all([store.initialize(), store.initialize()])

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.user).toMatchObject({ id: 'user-1' })
  })

  it('keeps asking until the server answers', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        headers: new Headers(),
      } as Response)
      .mockResolvedValueOnce(ME)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    const initializing = store.initialize()
    await vi.runAllTimersAsync()
    await initializing

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(store.initialized).toBe(true)
  })

  it.each([
    ['the answer takes too long', new DOMException('', 'TimeoutError')],
    ['Safari is offline', new TypeError('Load failed')],
  ])('keeps asking when %s', async (_when, failure) => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockRejectedValueOnce(failure).mockResolvedValueOnce(ME)

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    const initializing = store.initialize()
    await vi.runAllTimersAsync()
    await initializing

    expect(store.user).toMatchObject({ id: 'user-1' })
  })

  // A bug, not the network: asking again would never end
  it("stops asking, and logs it, when it can't use the answer", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(fetch).mockResolvedValue(Response.json(null))

    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()

    expect(fetch).toHaveBeenCalledOnce()
    expect(store.user).toBeNull()
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('unexpected error'),
      expect.any(TypeError)
    )
    logged.mockRestore()
  })

  // With the same limit every time, a slow connection would never get through
  it('gives a slow server longer each time, up to 30 seconds', async () => {
    vi.useFakeTimers()
    const limits = vi.spyOn(AbortSignal, 'timeout')
    for (let i = 0; i < 4; i++) {
      vi.mocked(fetch).mockRejectedValueOnce(
        new DOMException('', 'TimeoutError')
      )
    }
    vi.mocked(fetch).mockResolvedValueOnce(ME)

    const { useAuthStore } = await import('./auth')
    const initializing = useAuthStore().initialize()
    await vi.runAllTimersAsync()
    await initializing

    expect(limits.mock.calls.flat()).toEqual([
      5_000, 10_000, 20_000, 30_000, 30_000,
    ])
    limits.mockRestore()
  })
})

// The session ended while the app was closed, for longer than the user is cached
describe('auth store – initialize() finding the session ended', () => {
  const OWNER = STORAGE_NAMES.queueOwnerKey

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    setActivePinia(createPinia())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({}, { status: 401 }))
    )
    localStorage.clear()
    workspaces.linkedWorkspaceId = null
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function clearPool() {
    const { clearAll } = await import('@/api/poolDb')
    return vi.mocked(clearAll)
  }

  async function start() {
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()
    return store
  }

  it("[SYNC-G-106] [SYNC-G-108] clears the user's data but keeps their queue", async () => {
    localStorage.setItem(OWNER, 'user-1')

    const store = await start()

    expect(await clearPool()).toHaveBeenCalledOnce()
    expect(localStorage.getItem(OWNER)).toBe('user-1')
    expect(store.sessionExpired).toBe(true)
  })

  it('[SYNC-G-106] finishes a sign-out that could not clear everything', async () => {
    localStorage.setItem(OWNER, BEING_CLEARED)

    const store = await start()

    expect(await clearPool()).toHaveBeenCalledOnce()
    expect(localStorage.getItem(OWNER)).toBeNull()
    expect(store.sessionExpired).toBe(false)
  })

  it('clears nothing when nobody was signed in', async () => {
    const store = await start()

    expect(await clearPool()).not.toHaveBeenCalled()
    expect(store.sessionExpired).toBe(false)
  })

  it('leaves the data of someone who signed in from another tab before the answer', async () => {
    localStorage.setItem(OWNER, 'user-1')
    vi.mocked(fetch).mockImplementationOnce(async () => {
      seedCache()
      return Response.json({}, { status: 401 })
    })

    const store = await start()

    expect(await clearPool()).not.toHaveBeenCalled()
    expect(store.signedInElsewhere).toBe(true)
  })

  it('keeps the workspace of the link the page was opened with', async () => {
    localStorage.setItem(OWNER, 'user-1')
    workspaces.linkedWorkspaceId = 'ws-9'

    await start()

    expect(workspaces.openFromLink).toHaveBeenCalledWith('ws-9')
  })

  it("shows the login page when the data can't be cleared", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(OWNER, 'user-1')
    const clear = await clearPool()
    clear.mockReturnValueOnce(new Promise(() => {}))

    const starting = start()
    await vi.waitFor(() => expect(clear).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(5_000)
    const store = await starting

    expect(store.initialized).toBe(true)
    expect(store.sessionExpired).toBe(true)
  })
})

// Someone can sign in outside this page: from another tab, or in a sign-in
// that set the cookie but got no further
describe('auth store – initialize() finding a sign-in made elsewhere', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function me(userId: string): Response {
    return Response.json({
      user_id: userId,
      email: `${userId}@example.com`,
      name: userId,
    })
  }

  function signedOut(): Response {
    return Response.json({}, { status: 401 })
  }

  function meAnswers(...answers: Response[]): void {
    for (const answer of answers) {
      vi.mocked(fetch).mockResolvedValueOnce(answer)
    }
  }

  async function startedStore() {
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    await store.initialize()
    return store
  }

  it('[SYNC-G-115] leaves a sign-in found after the page started to a fresh start', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    meAnswers(signedOut(), me('user-2'))
    const store = await startedStore()
    expect(store.signedInElsewhere).toBe(false)

    await store.initialize()

    expect(store.signedInElsewhere).toBe(true)
    expect(store.user).toBeNull()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
  })

  it('[SYNC-G-106] [SYNC-G-103] leaves the previous account before starting as someone else', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    queueMocks.storedCount.mockResolvedValueOnce(3)
    mockStopPersisting.mockClear()
    meAnswers(me('user-2'))

    const store = await startedStore()

    expect(mockStopPersisting).toHaveBeenCalledOnce()
    expect(notificationMocks.showError).toHaveBeenCalledWith(
      '3 unsent changes from the account previously signed in on this device were discarded.'
    )
    expect(store.user).toMatchObject({ id: 'user-2' })
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-2')
  })

  it("[SYNC-G-106] starts again when the page shows another user's cached data", async () => {
    seedCache()
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    meAnswers(me('user-2'))

    const store = await startedStore()
    await vi.waitFor(() => expect(mockRestartPage).toHaveBeenCalledOnce())

    // Without the cached user, that start leaves their account
    expect(localStorage.getItem(AUTH_USER_KEY)).toBeNull()
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
    expect(store.user).toMatchObject({ id: 'user-1' })
  })

  it("stays signed out, without starting again for ever, when it can't leave the previous account", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    mockStopPersisting.mockImplementationOnce(() => {
      throw new Error('storage is broken')
    })
    meAnswers(me('user-2'), me('user-2'))

    const store = await startedStore()
    await store.initialize()

    expect(store.user).toBeNull()
    expect(store.initialized).toBe(true)
    expect(store.signedInElsewhere).toBe(false)
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
    expect(notificationMocks.showError).toHaveBeenCalledWith(
      "Couldn't remove the data of the account previously signed in on this device. Reload the page to try again."
    )
  })

  it('finds a sign-in by the user another tab cached, also offline', async () => {
    meAnswers(signedOut())
    const store = await startedStore()
    seedCache()
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))

    await store.initialize()

    expect(store.signedInElsewhere).toBe(true)
  })

  it("isn't a sign-in made elsewhere when the user signs in here meanwhile", async () => {
    let answerQuestion!: (response: Response) => void
    meAnswers(signedOut())
    const store = await startedStore()
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise((resolve) => {
        answerQuestion = resolve
      })
    )
    const asking = store.initialize()

    meAnswers(me('user-1'), me('user-1')) // the link's verification, then who it is
    await store.verifyToken('tok')
    answerQuestion(me('user-1'))
    await asking

    expect(store.signedInElsewhere).toBe(false)
    expect(store.user).toMatchObject({ id: 'user-1' })
  })

  it("doesn't wait for ever for storage that never answers", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    queueMocks.storedCount.mockReturnValueOnce(new Promise(() => {}))
    meAnswers(me('user-2'))
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    void store.initialize()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(store.initialized).toBe(true)
    expect(store.user).toBeNull()
  })

  it('keeps the workspace of the link the page was opened with', async () => {
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    workspaces.linkedWorkspaceId = 'ws-2'
    meAnswers(me('user-2'))

    await startedStore()

    expect(workspaces.openFromLink).toHaveBeenCalledExactlyOnceWith('ws-2')
  })

  it('[SYNC-G-106] lets a sign-in wait for a clean-up that outlasted the start', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    let answerStorage!: (count: number) => void
    queueMocks.storedCount.mockReturnValueOnce(
      new Promise((resolve) => {
        answerStorage = resolve
      })
    )
    mockStopPersisting.mockClear()
    meAnswers(me('user-2'))
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    void store.initialize()
    await vi.advanceTimersByTimeAsync(5_000)

    meAnswers(Response.json({}), me('user-1')) // the link, then who it is
    const signingIn = store.verifyToken('tok')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.user).toBeNull()
    answerStorage(0)
    await signingIn

    expect(mockStopPersisting).toHaveBeenCalled()
    expect(store.user).toMatchObject({ id: 'user-1' })
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-1')
  })

  // The browser has the new session by then, so a fresh start signs in. Not
  // at the login link, which is used up.
  it('starts again at home when that clean-up never ends', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockRestartAtHome.mockClear()
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    queueMocks.storedCount.mockReturnValueOnce(new Promise(() => {}))
    meAnswers(me('user-2'))
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()
    void store.initialize()
    await vi.advanceTimersByTimeAsync(5_000)

    meAnswers(Response.json({}), me('user-1')) // the link, then who it is
    const signingIn = expect(store.verifyToken('tok')).rejects.toThrow(
      'in time'
    )
    await vi.advanceTimersByTimeAsync(14_000)
    expect(mockRestartAtHome).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    await signingIn

    expect(mockRestartAtHome).toHaveBeenCalledOnce()
    expect(store.user).toBeNull()
  })

  it("[SYNC-G-106] starts again when another tab took the storage over while it asked who's signed in", async () => {
    seedCache()
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    mockRestartPage.mockClear()
    vi.mocked(fetch).mockImplementationOnce(async () => {
      localStorage.setItem(LAST_USER_ID_KEY, 'user-2')
      return me('user-1')
    })

    await startedStore()

    await vi.waitFor(() => expect(mockRestartPage).toHaveBeenCalledOnce())
    expect(localStorage.getItem(LAST_USER_ID_KEY)).toBe('user-2')
  })

  // The link works once, and the browser has the new session by then
  it("doesn't send a login link again when only the user's details got lost", async () => {
    meAnswers(signedOut())
    const store = await startedStore()
    vi.mocked(fetch).mockClear()
    meAnswers(Response.json({}), Response.json({}, { status: 503 }))
    await expect(store.verifyToken('tok')).rejects.toMatchObject({
      status: 503,
    })
    meAnswers(me('user-1'))

    await store.verifyToken('tok')

    expect(store.user).toMatchObject({ id: 'user-1' })
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => url)
    expect(asked).toEqual(['/api/auth/verify', '/api/auth/me', '/api/auth/me'])
  })

  it('stays signed out here while someone else signs in on this page', async () => {
    meAnswers(me('user-1'))
    const store = await startedStore()
    let userDuringCleanUp: unknown = 'not cleaned up'
    mockStopPersisting.mockImplementationOnce(() => {
      userDuringCleanUp = store.user
    })
    meAnswers(Response.json({}), me('user-2')) // the link, then who it is

    await store.verifyToken('tok')

    expect(userDuringCleanUp).toBeNull()
    expect(store.user).toMatchObject({ id: 'user-2' })
  })

  it('[SYNC-G-106] asks again when another tab signed someone in before the answer', async () => {
    vi.useFakeTimers()
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    vi.mocked(fetch).mockImplementationOnce(async () => {
      localStorage.setItem(LAST_USER_ID_KEY, 'user-2')
      return me('user-1')
    })
    meAnswers(me('user-2'))
    mockStopPersisting.mockClear()
    const { useAuthStore } = await import('./auth')
    const store = useAuthStore()

    void store.initialize()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(store.user).toMatchObject({ id: 'user-2' })
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  it.each([
    ['without a cached user', () => {}],
    ['with a cached user', () => seedCache()],
  ])(
    'asks again at once when the browser comes online, %s',
    async (_who, cache) => {
      vi.useFakeTimers()
      localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
      cache()
      vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
      const { useAuthStore } = await import('./auth')
      const store = useAuthStore()
      void store.initialize()
      await vi.advanceTimersByTimeAsync(40_000) // by now it waits 30 s

      vi.mocked(fetch).mockResolvedValue(me('user-1'))
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)

      expect(store.account?.name).toBe('user-1')
    }
  )

  // Signing out leaves the storage nobody's, or being cleared while another
  // tab is still at it. An expired session keeps it for its user.
  it.each([
    ['user-1', true],
    [null, false],
    [BEING_CLEARED, false],
  ])(
    '[SYNC-G-108] knows whether the session expired when the storage is of %s',
    async (owner, expired) => {
      if (owner !== null) {
        localStorage.setItem(LAST_USER_ID_KEY, owner)
      }
      meAnswers(signedOut())

      const store = await startedStore()

      expect(store.sessionExpired).toBe(expired)
    }
  )

  it("doesn't call the session expired when the previous account can't be left", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    mockStopPersisting.mockImplementationOnce(() => {
      throw new Error('storage is broken')
    })
    meAnswers(me('user-2'))

    const store = await startedStore()

    expect(store.user).toBeNull()
    expect(store.sessionExpired).toBe(false)
  })

  it('asks again about the session after signing in on a page that failed to start', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    localStorage.setItem(LAST_USER_ID_KEY, 'user-1')
    mockStopPersisting.mockImplementationOnce(() => {
      throw new Error('storage is broken')
    })
    meAnswers(me('user-2'))
    const store = await startedStore()
    meAnswers(Response.json({}), me('user-2'))
    await store.verifyToken('tok')
    store.$reset()
    meAnswers(signedOut())

    await store.initialize()

    expect(store.sessionExpired).toBe(true)
  })
})
