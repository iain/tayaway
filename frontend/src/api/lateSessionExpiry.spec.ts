// A sign-in without a reload, as a passkey does, can be overtaken by the
// refusal of a request sent in the session before it. These run the real
// client, auth store and expiry handling together.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const mocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  showError: vi.fn(),
  teardownSession: vi.fn(async () => {}),
  restartPage: vi.fn(async () => {}),
}))

vi.mock('@/router', () => ({ default: { push: mocks.routerPush } }))
vi.mock('@/api/teardownSession', () => ({
  teardownSession: mocks.teardownSession,
  untilTornDown: async () => {},
}))
vi.mock('@/api/restartPage', () => ({ restartPage: mocks.restartPage }))
vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { startPersisting: vi.fn(), stopPersisting: vi.fn() },
}))
vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showError: mocks.showError }),
}))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({ connect: vi.fn() }),
}))
vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => ({
    initialize: vi.fn(),
    clientId: vi.fn(),
    storedCount: vi.fn(async () => 0),
    storedRejectionCount: vi.fn(async () => 0),
    storedCommandIds: vi.fn(async () => ['made-in-the-new-session']),
  }),
}))
vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(async () => ({})),
  startRegistration: vi.fn(),
}))

const { rawApi } = await import('./client')
const { EarlierSessionError } = await import('./signIns')
const { handleSessionExpired } = await import('./sessionExpired')
const { useAuthStore, SignOutFailedError } = await import('@/stores/auth')

const ME = { user_id: 'user-1', email: 'user@example.com', name: 'Test User' }

function answer(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status })
}

// Answers each request by its path; `slow` paths wait to be answered by hand
function stubServer() {
  const waiting = new Map<string, (response: Response) => void>()
  const slow = new Set<string>()
  let signedIn = true
  let me = ME
  let reachable = true
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api', '')
      if (slow.has(path)) {
        slow.delete(path)
        return new Promise<Response>((resolve) => waiting.set(path, resolve))
      } else if (!reachable) {
        throw new TypeError('Failed to fetch')
      } else if (path === '/auth/passkeys/authenticate/begin') {
        return answer(200, { options: {}, challengeToken: 'challenge' })
      } else if (path === '/auth/passkeys/authenticate/complete') {
        signedIn = true
        return answer(200)
      } else if (!signedIn) {
        return answer(401, { error: 'Unauthorized' })
      } else {
        return answer(200, me)
      }
    })
  )
  return {
    holdNext: (path: string) => slow.add(path),
    refuseHeld: (path: string) =>
      waiting.get(path)!(answer(401, { error: 'Unauthorized' })),
    // For when a later request to the same path is held too
    answerOfHeld: (path: string, body: unknown) => {
      const respond = waiting.get(path)!
      return () => respond(answer(200, body))
    },
    refusalOfHeld: (path: string) => {
      const respond = waiting.get(path)!
      return () => respond(answer(401, { error: 'Unauthorized' }))
    },
    acceptHeld: (path: string, body: unknown) =>
      waiting.get(path)!(answer(200, body)),
    endSession: () => (signedIn = false),
    // Signed in somewhere the page can't see, such as another tab
    startSession: (userId = ME.user_id) => {
      signedIn = true
      me = { ...ME, user_id: userId }
    },
    goOffline: () => (reachable = false),
  }
}

async function settle(): Promise<void> {
  await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}

describe('a refusal that arrives after signing in again', () => {
  let server: ReturnType<typeof stubServer>

  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    server = stubServer()
    await useAuthStore().authenticateWithPasskey()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function expireSession(): Promise<void> {
    server.endSession()
    await rawApi.get('/events').catch(() => undefined)
    await settle()
    expect(mocks.routerPush).toHaveBeenCalled()
    vi.clearAllMocks()
  }

  // A request sent in a session that ends before it is answered
  async function sendThenExpire(path: string) {
    server.holdNext(path)
    const late = rawApi.get(path)
    await expireSession()
    return { late }
  }

  it('[SYNC-G-115] leaves the new session signed in', async () => {
    const { late } = await sendThenExpire('/auth/ws-ticket')
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/auth/ws-ticket')
    await expect(late).rejects.toThrow(EarlierSessionError)
    await settle()

    expect(useAuthStore().isAuthenticated).toBe(true)
    expect(mocks.teardownSession).not.toHaveBeenCalled()
    expect(mocks.routerPush).not.toHaveBeenCalled()
  })

  it('[SYNC-G-115] leaves a session found on navigating signed in', async () => {
    const { late } = await sendThenExpire('/auth/ws-ticket')
    server.startSession()
    await useAuthStore().initialize()
    expect(useAuthStore().isAuthenticated).toBe(true)

    server.refuseHeld('/auth/ws-ticket')
    await expect(late).rejects.toThrow(EarlierSessionError)
    await settle()

    expect(useAuthStore().isAuthenticated).toBe(true)
  })

  it('[SYNC-G-115] leaves the new session signed in when the check at startup is refused late', async () => {
    setActivePinia(createPinia())
    server.holdNext('/auth/me')
    await useAuthStore().initialize()
    await expireSession()
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/auth/me')
    await settle()

    expect(useAuthStore().isAuthenticated).toBe(true)
    expect(mocks.teardownSession).not.toHaveBeenCalled()
  })

  it("[SYNC-G-115] doesn't ask someone who just signed in to log in", async () => {
    const { late } = await sendThenExpire('/events/1')
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/events/1')

    await expect(late).rejects.toThrow(EarlierSessionError)
    expect(mocks.showError).not.toHaveBeenCalled()
  })

  it('[SYNC-G-108] still ends the new session when that one is refused', async () => {
    await expireSession()
    await useAuthStore().authenticateWithPasskey()

    await expireSession()

    expect(useAuthStore().isAuthenticated).toBe(false)
  })

  it('[SYNC-G-115] leaves someone signed in who did so while navigating asked who they were', async () => {
    await expireSession()
    server.holdNext('/auth/me')
    const navigating = useAuthStore().initialize()
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/auth/me')
    await navigating

    expect(useAuthStore().isAuthenticated).toBe(true)
  })

  it("[SYNC-G-106] doesn't have a change sent again while the previous account may still own the queue", async () => {
    server.holdNext('/events/1')
    const late = rawApi.put('/events/1', {})
    server.holdNext('/auth/me')
    const signingIn = useAuthStore().authenticateWithPasskey()
    await settle()

    server.refuseHeld('/events/1')
    await expect(late).rejects.toMatchObject({ status: 401 })

    server.acceptHeld('/auth/me', { ...ME, user_id: 'user-2' })
    await signingIn
  })

  it('[SYNC-G-115] ignores who was signed in before', async () => {
    setActivePinia(createPinia())
    server.holdNext('/auth/me')
    await useAuthStore().initialize()
    await expireSession()
    await useAuthStore().authenticateWithPasskey()

    server.acceptHeld('/auth/me', { ...ME, user_id: 'user-before' })
    await settle()

    expect(useAuthStore().currentUserId).toBe('user-1')
  })

  it("[SYNC-G-103] doesn't take a sign-out refused late as leave to discard newer changes", async () => {
    server.holdNext('/auth/logout')
    const signingOut = useAuthStore().logout({ discardUnsent: true })
    await settle()
    await expireSession()
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/auth/logout')
    await expect(signingOut).rejects.toThrow(SignOutFailedError)

    expect(await useAuthStore().finishLostSignOut()).toBe(false)
  })

  it('says so when a change was refused with the session before', async () => {
    server.holdNext('/auth/sessions/1')
    const late = rawApi.delete('/auth/sessions/1')
    await expireSession()
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/auth/sessions/1')
    await expect(late).rejects.toThrow(EarlierSessionError)

    expect(mocks.showError).toHaveBeenCalledWith(
      'You signed in again before this was done. Try again.'
    )
  })

  it("doesn't call a queued change refused with the session before failed", async () => {
    server.holdNext('/events/1')
    const late = rawApi.put(
      '/events/1',
      {},
      { syncMutation: { clientId: 'client-1', mutationId: 1 } }
    )
    await expireSession()
    await useAuthStore().authenticateWithPasskey()

    server.refuseHeld('/events/1')
    await expect(late).rejects.toThrow(EarlierSessionError)

    expect(mocks.showError).not.toHaveBeenCalled()
  })

  describe('while the browser has a session again', () => {
    // A request of a session that ended, refused only now
    async function refuseLate(meanwhile: () => unknown): Promise<void> {
      server.holdNext('/events/1')
      const late = rawApi.get('/events/1').catch(() => undefined)
      await meanwhile()
      server.refuseHeld('/events/1')
      await late
      await settle()
    }

    it('[SYNC-G-115] stays signed in when that is the same user', async () => {
      await refuseLate(() => server.startSession())

      expect(useAuthStore().isAuthenticated).toBe(true)
      expect(mocks.teardownSession).not.toHaveBeenCalled()
      expect(mocks.routerPush).not.toHaveBeenCalled()
    })

    it("[SYNC-G-106] starts again as another user, leaving that user's storage alone", async () => {
      await refuseLate(() => server.startSession('user-2'))

      expect(mocks.restartPage).toHaveBeenCalledOnce()
      expect(mocks.teardownSession).not.toHaveBeenCalled()
    })

    it('[SYNC-G-115] lets a sign-in on this page finish', async () => {
      let signingIn: Promise<unknown> | undefined
      await refuseLate(async () => {
        server.holdNext('/auth/me')
        signingIn = useAuthStore().authenticateWithPasskey()
        await settle()
      })
      server.acceptHeld('/auth/me', { ...ME, user_id: 'user-2' })
      await signingIn
      await settle()

      expect(useAuthStore().currentUserId).toBe('user-2')
      expect(mocks.restartPage).not.toHaveBeenCalled()
      expect(mocks.teardownSession).toHaveBeenCalledOnce()
      expect(mocks.routerPush).not.toHaveBeenCalled()
    })
  })

  it('[SYNC-G-115] lets a sign-in finish that started while it asked', async () => {
    server.endSession()
    server.holdNext('/auth/me')
    const expiring = handleSessionExpired()
    await settle()
    const refuse = server.refusalOfHeld('/auth/me')
    server.holdNext('/auth/me')
    const signingIn = useAuthStore().authenticateWithPasskey()
    await settle()
    refuse()
    await settle()
    server.acceptHeld('/auth/me', ME)
    await Promise.all([expiring, signingIn])

    expect(useAuthStore().isAuthenticated).toBe(true)
    expect(mocks.teardownSession).not.toHaveBeenCalled()
  })

  it('[SYNC-G-115] lets a sign-in finish when the check at startup is refused meanwhile', async () => {
    setActivePinia(createPinia())
    server.holdNext('/auth/me')
    await useAuthStore().initialize()
    const refuse = server.refusalOfHeld('/auth/me')
    server.holdNext('/auth/me')
    const signingIn = useAuthStore().authenticateWithPasskey()
    await settle()

    refuse()
    await settle()
    server.acceptHeld('/auth/me', ME)
    await signingIn
    await settle()

    expect(useAuthStore().isAuthenticated).toBe(true)
    expect(mocks.teardownSession).not.toHaveBeenCalled()
    expect(mocks.routerPush).not.toHaveBeenCalled()
  })

  // Showing a user without starting the rest would leave the app unconnected
  it.each([
    ['at startup', () => useAuthStore().initialize()],
    ['after a refusal', () => handleSessionExpired()],
  ])(
    '[SYNC-G-115] shows nobody when the check %s ends after a failed sign-in',
    async (when, check) => {
      if (when === 'at startup') setActivePinia(createPinia())
      server.holdNext('/auth/me')
      void check()
      await settle()
      const answerCheck = server.answerOfHeld('/auth/me', ME)
      server.startSession('user-2')
      mocks.teardownSession.mockRejectedValueOnce(new Error('No storage'))
      await expect(useAuthStore().authenticateWithPasskey()).rejects.toThrow(
        'No storage'
      )

      answerCheck()
      await settle()

      expect(useAuthStore().user).toBeNull()
    }
  )

  // What the server says when a session is ended from another device
  it('[SYNC-G-115] ignores the end of a session that was replaced since', async () => {
    await handleSessionExpired()

    expect(useAuthStore().isAuthenticated).toBe(true)
    expect(mocks.teardownSession).not.toHaveBeenCalled()
  })

  it('[SYNC-G-108] believes a refusal it has no answer about', async () => {
    server.goOffline()

    await handleSessionExpired()

    expect(useAuthStore().isAuthenticated).toBe(false)
    expect(mocks.teardownSession).toHaveBeenCalledWith({ keepQueue: true })
  })
})
