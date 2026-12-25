// An answer can arrive after the session it was asked in has ended. These
// run the real client, auth store, object pool and teardown together.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { makeEvent, makeMember, makeNotification } from '@/test/factories'

const mocks = vi.hoisted(() => ({
  clearPool: vi.fn(async () => {}),
  clearUserCaches: vi.fn(async () => {}),
  enqueue: vi.fn(),
  routerPush: vi.fn(),
  showError: vi.fn(),
}))

vi.mock('@/router', () => ({ default: { push: mocks.routerPush } }))
vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showError: mocks.showError }),
}))
vi.mock('@/api/poolDb', () => ({ clearAll: mocks.clearPool }))
vi.mock('@/api/clearUserCaches', () => ({
  clearUserCaches: mocks.clearUserCaches,
}))
vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { startPersisting: vi.fn(), stopPersisting: vi.fn() },
}))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({ connect: vi.fn(), $reset: vi.fn() }),
}))
vi.mock('@/stores/commandQueue', () => ({
  CommandQueuedError: class extends Error {},
  useCommandQueueStore: () => ({
    enqueue: mocks.enqueue,
    pendingList: [],
    initialize: vi.fn(),
    reset: vi.fn(),
    clientId: vi.fn(),
    sendEverythingNow: vi.fn(),
    storedCount: vi.fn(async () => 0),
    storedRejectionCount: vi.fn(async () => 0),
  }),
}))
vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(async () => ({})),
  startRegistration: vi.fn(),
}))

const { api, rawApi } = await import('./client')
const { handleSessionExpired } = await import('./sessionExpired')
const { useAuthStore } = await import('@/stores/auth')
const { useInboxStore } = await import('@/stores/inbox')
const { useObjectPoolStore } = await import('@/stores/objectPool')
const { useWorkspaceStore } = await import('@/stores/workspace')

function answer(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

function me(userId: string) {
  return { user_id: userId, email: `${userId}@example.com`, name: userId }
}

// Answers each request by its path; held paths wait to be answered by hand
function stubServer() {
  const waiting = new Map<string, (response: Response) => void>()
  const held = new Set<string>()
  let userId = ''
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = url.replace('/api', '')
      if (held.delete(path)) {
        return new Promise<Response>((resolve) => waiting.set(path, resolve))
      } else if (path === '/auth/passkeys/authenticate/begin') {
        return answer({ options: {}, challengeToken: 'challenge' })
      } else {
        return answer(me(userId))
      }
    })
  )
  return {
    holdNext: (path: string) => held.add(path),
    answerHeld: (path: string, body: unknown) =>
      waiting.get(path)!(answer(body)),
    refuseHeld: (path: string, status = 401) =>
      waiting.get(path)!(answer({}, status)),
    signIn: async (id: string) => {
      userId = id
      await useAuthStore().authenticateWithPasskey()
    },
  }
}

describe('an answer that arrives after its session ended', () => {
  let server: ReturnType<typeof stubServer>

  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    server = stubServer()
    await server.signIn('alice')
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function askForEvent() {
    server.holdNext('/events/1')
    return api.get('/events/1')
  }

  function answerWithEvent(): void {
    server.answerHeld('/events/1', { objects: [makeEvent({ id: 'event-1' })] })
  }

  function holdsEvent(): boolean {
    return useObjectPoolStore().get('event', 'event-1') !== undefined
  }

  it('is kept while the session lasts', async () => {
    const asked = askForEvent()

    answerWithEvent()
    await asked

    expect(holdsEvent()).toBe(true)
  })

  it("[SYNC-G-106] doesn't show the next user what the one before asked for", async () => {
    const asked = askForEvent()
    await useAuthStore().logout()
    await server.signIn('bob')
    useWorkspaceStore().currentWorkspaceId = 'ws-1'

    answerWithEvent()
    await asked

    expect(holdsEvent()).toBe(false)
  })

  it('[SYNC-G-106] leaves nothing behind for the next user when nobody is signed in', async () => {
    const asked = askForEvent()
    await useAuthStore().logout()

    answerWithEvent()
    await asked

    expect(holdsEvent()).toBe(false)
  })

  it('[SYNC-G-115] leaves nothing behind when the session expired', async () => {
    const asked = askForEvent()
    await handleSessionExpired({ confirmed: true })

    answerWithEvent()
    await asked

    expect(holdsEvent()).toBe(false)
  })

  describe('when it is a refusal', () => {
    it.each([401, 403, 404])(
      "doesn't show the %s of a read to whoever is there now",
      async (status) => {
        const asked = askForEvent()
        await useAuthStore().logout()

        server.refuseHeld('/events/1', status)

        await expect(asked).rejects.toMatchObject({ status })
        expect(mocks.showError).not.toHaveBeenCalled()
      }
    )

    it('shows it while the session lasts', async () => {
      const asked = askForEvent()

      server.refuseHeld('/events/1', 404)

      await expect(asked).rejects.toMatchObject({ status: 404 })
      expect(mocks.showError).toHaveBeenCalledOnce()
    })

    it("doesn't show that of a queued change, which the queue reports", async () => {
      const path = '/events/1'
      server.holdNext(path)
      const syncMutation = { clientId: 'client-1', mutationId: 1 }
      const sent = rawApi.put(path, {}, { syncMutation })
      await handleSessionExpired({ confirmed: true })

      server.refuseHeld(path, 403)

      await expect(sent).rejects.toMatchObject({ status: 403 })
      expect(mocks.showError).not.toHaveBeenCalled()
    })

    it('shows that of a change that is lost with it', async () => {
      server.holdNext('/invites/1')
      const sent = rawApi.delete('/invites/1')
      await useAuthStore().logout()

      server.refuseHeld('/invites/1', 403)

      await expect(sent).rejects.toMatchObject({ status: 403 })
      expect(mocks.showError).toHaveBeenCalledOnce()
    })
  })

  it('[SYNC-G-115] lets a sign-in wait until the session before is cleared', async () => {
    let finishClearing = () => {}
    mocks.clearPool.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishClearing = resolve))
    )
    const expiring = handleSessionExpired({ confirmed: true })
    await vi.waitFor(() => expect(mocks.clearPool).toHaveBeenCalled())

    const signingIn = server.signIn('alice')
    await flushPromises()
    finishClearing()
    await Promise.all([expiring, signingIn])

    expect(useAuthStore().currentUserId).toBe('alice')
    // Where the next start finds her
    expect(localStorage.getItem('tayaway_auth_user')).toContain('alice')
  })

  it('[SYNC-G-106] leaves nothing behind while another user is signing in', async () => {
    const asked = askForEvent()
    mocks.clearUserCaches.mockImplementationOnce(async () => {
      answerWithEvent()
      await asked
    })

    await server.signIn('bob')

    expect(mocks.clearUserCaches).toHaveBeenCalledOnce()
    expect(holdsEvent()).toBe(false)
  })

  describe('while the next user is signing in', () => {
    // Bob's sign-in clears what Alice left when `arrive` runs
    async function signInWhile(arrive: () => void): Promise<void> {
      mocks.clearUserCaches.mockImplementationOnce(async () => {
        arrive()
        await flushPromises()
        await vi.dynamicImportSettled()
        await flushPromises()
      })
      await server.signIn('bob')
      await flushPromises()
    }

    function expectBobSignedIn(): void {
      expect(useAuthStore().currentUserId).toBe('bob')
      expect(mocks.clearUserCaches).toHaveBeenCalledOnce()
      expect(mocks.routerPush).not.toHaveBeenCalled()
    }

    it.each([
      ['confirmed', () => server.answerHeld('/auth/me', me('alice'))],
      ['refused', () => server.refuseHeld('/auth/me')],
    ])(
      "[SYNC-G-115] isn't disturbed when the session before is %s",
      async (_what, arrive) => {
        setActivePinia(createPinia())
        server.holdNext('/auth/me')
        await useAuthStore().initialize()

        await signInWhile(arrive)

        expectBobSignedIn()
      }
    )

    it("[SYNC-G-115] isn't disturbed when a request of the session before is refused", async () => {
      const asked = askForEvent().catch(() => {})

      await signInWhile(() => server.refuseHeld('/events/1'))
      await asked

      expectBobSignedIn()
    })
  })

  it.each([
    ['refused', () => Promise.reject(new Error('Refused'))],
    ['accepted', () => Promise.resolve({ data: null, status: 200 })],
  ])(
    '[SYNC-G-106] leaves the next user alone when a profile change is %s late',
    async (_what, outcome) => {
      let finish = () => {}
      mocks.enqueue.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (finish = resolve))
        return outcome()
      })
      useObjectPoolStore().set(
        makeMember({ id: 'member-1', userId: 'alice', name: 'Alice' }),
        { scope: Scope.workspace('ws-1') }
      )
      const saving = useAuthStore()
        .updateProfile({ name: 'Alicia' })
        .catch(() => {})
      await flushPromises()
      await useAuthStore().logout()
      await server.signIn('bob')
      // The workspace both are in
      useObjectPoolStore().set(
        makeMember({ id: 'member-1', userId: 'alice', name: 'Alice' }),
        { scope: Scope.workspace('ws-1') }
      )

      finish()
      await saving

      expect(useAuthStore().user).toMatchObject({ id: 'bob', name: 'bob' })
    }
  )

  it("[SYNC-G-106] doesn't show the next user the notifications of the one before", async () => {
    server.holdNext('/notifications')
    const loading = useInboxStore().load()
    await useAuthStore().logout()
    await server.signIn('bob')

    server.answerHeld('/notifications', {
      objects: [makeNotification({ id: 'n-1' })],
    })
    await loading

    expect(useInboxStore().notifications).toEqual([])
    expect(useInboxStore().loading).toBe(false)
  })

  it("[SYNC-G-106] doesn't sign someone in again who signed out meanwhile", async () => {
    setActivePinia(createPinia())
    server.holdNext('/auth/me')
    await useAuthStore().initialize()
    expect(useAuthStore().currentUserId).toBe('alice')
    await useAuthStore().logout()

    server.answerHeld('/auth/me', me('alice'))
    await flushPromises()

    expect(useAuthStore().isAuthenticated).toBe(false)
    expect(localStorage.length).toBe(0)
  })
})
