import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const mockReset = vi.fn()
const mockRouterPush = vi.fn()
const mockWebSocketReset = vi.fn()
const mockCommandQueueReset = vi.fn()
const mockPoolDbClearAll = vi.fn()
const mockPoolReset = vi.fn()
const mockWorkspaceReset = vi.fn()
const mockStopPersisting = vi.fn()
const mockFinishLostSignOut = vi.fn(async () => false)
const mockSessionHasEnded = vi.fn(async () => true)

let mockIsAuthenticated = true

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get isAuthenticated() {
      return mockIsAuthenticated
    },
    $reset: mockReset,
    finishLostSignOut: mockFinishLostSignOut,
    sessionHasEnded: mockSessionHasEnded,
  }),
}))

vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: {
    stopPersisting: mockStopPersisting,
  },
}))

vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({
    $reset: mockWebSocketReset,
  }),
}))

vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => ({
    reset: mockCommandQueueReset,
  }),
}))

vi.mock('@/api/poolDb', () => ({
  clearAll: mockPoolDbClearAll,
}))

vi.mock('@/stores/objectPool', () => ({
  useObjectPoolStore: () => ({
    $reset: mockPoolReset,
  }),
}))

vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({
    $reset: mockWorkspaceReset,
  }),
}))

// Not where the page is: that can be a login link that is used up
const mockRestartAtHome = vi.fn()
vi.mock('@/api/restartPage', () => ({ restartAtHome: mockRestartAtHome }))

vi.mock('@/router', () => ({
  default: { push: mockRouterPush },
}))

describe('handleSessionExpired', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    mockIsAuthenticated = true
    vi.clearAllMocks()
    localStorage.setItem('test_key', 'test_value')

    // Stub caches API. Includes a workbox precache entry so we can assert it
    // is preserved (clearing it would break offline cold-launch).
    vi.stubGlobal('caches', {
      keys: vi
        .fn()
        .mockResolvedValue([
          'api-auth',
          'workbox-precache-v2-https://tayaway.nl/',
        ]),
      delete: vi.fn().mockResolvedValue(true),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  async function callHandler() {
    const mod = await import('./sessionExpired')
    await mod.handleSessionExpired()
  }

  it('resets the auth store', async () => {
    await callHandler()
    expect(mockReset).toHaveBeenCalledOnce()
  })

  it('stops pool persistence', async () => {
    await callHandler()
    expect(mockStopPersisting).toHaveBeenCalledOnce()
  })

  it('resets the WebSocket store', async () => {
    await callHandler()
    expect(mockWebSocketReset).toHaveBeenCalledOnce()
  })

  // The queue keeps a command the server refused with 401; the same user
  // signing in again resumes it.
  it('[SYNC-G-108] keeps queued changes for after the user signs in again', async () => {
    await callHandler()
    expect(mockCommandQueueReset).not.toHaveBeenCalled()
  })

  // The marker is how the next sign-in tells whether the kept queue belongs
  // to the user signing in.
  it('[SYNC-G-106] remembers whose queue it kept', async () => {
    localStorage.setItem('tayaway_last_user_id', 'user-1')
    await callHandler()
    expect(localStorage.getItem('tayaway_last_user_id')).toBe('user-1')
  })

  // A start clears what an ended session left behind
  it('[SYNC-G-106] starts again when the storage is closed', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    mockPoolDbClearAll.mockRejectedValueOnce(new Error('Closed'))

    await callHandler()

    expect(mockRestartAtHome).toHaveBeenCalledOnce()
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  // Signing in as someone else has to read it
  it('[SYNC-G-106] starts again when only the queue is closed', async () => {
    const { noteQueueClosed } = await import('./storageClosed')
    noteQueueClosed()

    await callHandler()

    expect(mockRestartAtHome).toHaveBeenCalledOnce()
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it("[SYNC-G-106] starts again, without the user, when it can't finish a sign-out", async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    mockFinishLostSignOut.mockRejectedValueOnce(new Error('Closed'))

    await callHandler()

    expect(mockReset).toHaveBeenCalledBefore(mockRestartAtHome)
    expect(mockRestartAtHome).toHaveBeenCalledOnce()
  })

  it('clears IndexedDB pool cache', async () => {
    await callHandler()
    expect(mockPoolDbClearAll).toHaveBeenCalledOnce()
  })

  it('resets Pinia stores', async () => {
    await callHandler()
    expect(mockPoolReset).toHaveBeenCalledOnce()
    expect(mockWorkspaceReset).toHaveBeenCalledOnce()
  })

  it('clears all localStorage', async () => {
    await callHandler()
    expect(localStorage.getItem('test_key')).toBeNull()
  })

  it('clears user-data caches but preserves the workbox precache', async () => {
    await callHandler()
    expect(caches.keys).toHaveBeenCalledOnce()
    expect(caches.delete).toHaveBeenCalledWith('api-auth')
    expect(caches.delete).not.toHaveBeenCalledWith(
      'workbox-precache-v2-https://tayaway.nl/'
    )
  })

  // Otherwise an answer from /auth/me could sign them in again in between
  it('[SYNC-G-115] ends the session together with clearing the user', async () => {
    // Imported here, as the modules are reset for each test
    const { watchForSessionChange } = await import('@/api/signIns')
    const sessionChangedSince = watchForSessionChange()
    let endedAlready = false
    mockReset.mockImplementationOnce(() => {
      queueMicrotask(() => (endedAlready = sessionChangedSince()))
    })

    await callHandler()

    expect(endedAlready).toBe(true)
  })

  it('redirects to login with session_revoked reason', async () => {
    await callHandler()
    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'login',
      query: { reason: 'session_revoked' },
    })
  })

  it('[SYNC-G-106] finishes a sign-out the server carried out though its answer was lost', async () => {
    mockFinishLostSignOut.mockResolvedValueOnce(true)
    await callHandler()
    expect(mockRouterPush).toHaveBeenCalledWith({ name: 'login' })
    expect(mockStopPersisting).not.toHaveBeenCalled()
  })

  it("[SYNC-G-115] does nothing when the session didn't end", async () => {
    mockSessionHasEnded.mockResolvedValueOnce(false)
    await callHandler()
    expect(mockReset).not.toHaveBeenCalled()
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it('leaves a sign-out made while it asked alone', async () => {
    mockSessionHasEnded.mockImplementationOnce(async () => {
      mockIsAuthenticated = false
      return true
    })
    await callHandler()
    expect(mockReset).not.toHaveBeenCalled()
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it("doesn't ask the server again when that is where it was heard", async () => {
    const mod = await import('./sessionExpired')
    await mod.handleSessionExpired({ confirmed: true })
    expect(mockSessionHasEnded).not.toHaveBeenCalled()
    expect(mockReset).toHaveBeenCalledOnce()
  })

  it('does nothing when already logged out', async () => {
    mockIsAuthenticated = false
    await callHandler()
    expect(mockWebSocketReset).not.toHaveBeenCalled()
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  // Such as the client and the queue, for the same refused change
  it.each([true, false])(
    'gives calls at the same time one answer: %s',
    async (ended) => {
      let answer!: (ended: boolean) => void
      mockSessionHasEnded.mockReturnValueOnce(
        new Promise((resolve) => (answer = resolve))
      )
      const { handleSessionExpired } = await import('./sessionExpired')

      const calls = [handleSessionExpired(), handleSessionExpired()]
      await vi.waitFor(() => expect(mockSessionHasEnded).toHaveBeenCalled())
      answer(ended)

      expect(await Promise.all(calls)).toEqual([ended, ended])
      expect(mockSessionHasEnded).toHaveBeenCalledOnce()
    }
  )

  // The login page can wait for the server, and the queue waits for this
  it("doesn't wait for the login page to show", async () => {
    mockRouterPush.mockReturnValueOnce(new Promise(() => {}))
    const { handleSessionExpired } = await import('./sessionExpired')

    expect(await handleSessionExpired()).toBe(true)
  })

  it('resets handling flag after completion', async () => {
    const mod = await import('./sessionExpired')
    await mod.handleSessionExpired()

    // Reset mocks and re-authenticate for second call
    vi.clearAllMocks()
    mockIsAuthenticated = true

    await mod.handleSessionExpired()
    expect(mockReset).toHaveBeenCalledOnce()
  })

  it('tolerates caches API being unavailable', async () => {
    vi.stubGlobal('caches', {
      keys: vi.fn().mockRejectedValue(new Error('not available')),
      delete: vi.fn(),
    })

    await expect(callHandler()).resolves.not.toThrow()
    expect(mockRouterPush).toHaveBeenCalled()
  })
})
