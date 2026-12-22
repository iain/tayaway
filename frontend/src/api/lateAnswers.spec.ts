// An answer can arrive after the session it was asked in has ended. These
// run the real client, auth store, object pool and teardown together.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { makeEvent, makeNotification } from '@/test/factories'

const mocks = vi.hoisted(() => ({ clearUserCaches: vi.fn(async () => {}) }))

vi.mock('@/router', () => ({ default: { push: vi.fn() } }))
vi.mock('@/api/poolDb', () => ({ clearAll: vi.fn() }))
vi.mock('@/api/clearUserCaches', () => mocks)
vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { startPersisting: vi.fn(), stopPersisting: vi.fn() },
}))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({ connect: vi.fn(), $reset: vi.fn() }),
}))
vi.mock('@/stores/commandQueue', () => ({
  useCommandQueueStore: () => ({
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

const { api } = await import('./client')
const { handleSessionExpired } = await import('./sessionExpired')
const { useAuthStore } = await import('@/stores/auth')
const { useInboxStore } = await import('@/stores/inbox')
const { useObjectPoolStore } = await import('@/stores/objectPool')
const { useWorkspaceStore } = await import('@/stores/workspace')

function answer(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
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
    server = stubServer()
    await server.signIn('alice')
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
  })

  afterEach(() => {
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
    await handleSessionExpired()

    answerWithEvent()
    await asked

    expect(holdsEvent()).toBe(false)
  })

  it('[SYNC-G-106] leaves nothing behind while another user is signing in', async () => {
    const asked = askForEvent()
    mocks.clearUserCaches.mockImplementationOnce(async () => {
      answerWithEvent()
      await asked
    })

    await server.signIn('bob')

    expect(mocks.clearUserCaches).toHaveBeenCalled()
    expect(holdsEvent()).toBe(false)
  })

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
