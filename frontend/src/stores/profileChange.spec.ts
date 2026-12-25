// The user's own details while a change to them waits in the queue, with the
// real queue and its database
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { clearAll } from '@/api/commandDb'
import { STORAGE_NAMES } from '@/api/storageNames'
import {
  setTabCoordinatorForTests,
  type TabMessage,
} from '@/api/tabCoordinator'
import { okResponse } from '@/test/factories'

const { put } = vi.hoisted(() => ({ put: vi.fn() }))
vi.mock('@/api/client', () => ({ rawApi: { put } }))
vi.mock('./websocket', () => ({
  useWebSocketStore: () => ({
    state: 'disconnected',
    follows: () => false,
    setClientId: vi.fn(),
  }),
}))
vi.mock('@/router', () => ({ default: { push: vi.fn() } }))

import { useAuthStore } from './auth'
import { useCommandQueueStore } from './commandQueue'
import { useRetryRejection } from '@/composables/useRetryRejection'

const ME = {
  user_id: 'user-1',
  email: 'alice@example.com',
  name: 'Alice',
  phoneNumber: null,
  birthday: null,
  locationName: null,
  latitude: null,
  longitude: null,
  iban: 'NL02 •••• •••• 5678',
  ibanHolderName: 'A. Alice',
  timezone: null,
}
const PATH = '/users/user-1'
const NEW_IBAN = 'NL91ABNA0417164300'
const NEW_IBAN_SHOWN = 'NL91 •••• •••• 4300'

const offline = () => Promise.reject(new TypeError('Failed to fetch'))
const refused = () =>
  Promise.reject(Object.assign(new Error('Invalid IBAN'), { status: 422 }))

describe("the user's own details", () => {
  let auth: ReturnType<typeof useAuthStore>
  let queue: ReturnType<typeof useCommandQueueStore>
  let sender: boolean
  let posted: TabMessage[]
  let deliver: (message: TabMessage) => void

  beforeEach(async () => {
    sender = true
    posted = []
    setTabCoordinatorForTests({
      isSender: () => sender,
      post: (message) => posted.push(message),
      onMessage: (listener) => (deliver = listener),
      onBecomeSender: () => {},
    })
    localStorage.clear()
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-1')
    await clearAll()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(ME))
    )
    put.mockReset().mockImplementation(offline)
    await open()
  })

  afterEach(() => {
    queue.$reset()
    setTabCoordinatorForTests(null)
    vi.unstubAllGlobals()
  })

  async function open(): Promise<void> {
    setActivePinia(createPinia())
    auth = useAuthStore()
    queue = useCommandQueueStore()
    await auth.initialize()
    await queue.initialize()
  }

  async function sendQueue(): Promise<void> {
    await vi.waitFor(() => expect(queue.isProcessing).toBe(false))
    await queue.processQueue()
  }

  it('[SYNC-G-601] shows the old value again once the server refused a queued change', async () => {
    await auth.updateProfile({ iban: NEW_IBAN })
    expect(auth.user?.iban).toBe(NEW_IBAN_SHOWN)

    put.mockImplementation(refused)
    await sendQueue()

    expect(auth.user?.iban).toBe(ME.iban)
  })

  it('[SYNC-G-401] keeps a change the server accepted, and those still waiting after it', async () => {
    await auth.updateProfile({ ibanHolderName: 'Alice A.' })
    await auth.updateProfile({ ibanHolderName: '', timezone: 'Europe/Paris' })

    put.mockResolvedValueOnce(okResponse({ objects: [] }))
    await sendQueue()

    expect(queue.pendingList).toHaveLength(1)
    expect(auth.account?.ibanHolderName).toBe('Alice A.')
    expect(auth.user).toMatchObject({
      ibanHolderName: null,
      timezone: 'Europe/Paris',
    })

    put.mockResolvedValueOnce(okResponse({ objects: [] }))
    await sendQueue()

    expect(queue.pendingList).toEqual([])
    expect(auth.account).toEqual(auth.user)
    expect(auth.user).toMatchObject({
      ibanHolderName: null,
      timezone: 'Europe/Paris',
    })
  })

  it("isn't put back by an answer the server gave before it accepted the change", async () => {
    let answer = () => {}
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (answer = resolve))
      return Response.json({ ...ME, email: 'late@example.com' })
    })
    auth.checkSession()
    put.mockResolvedValueOnce(okResponse({ objects: [] }))
    await auth.updateProfile({ iban: NEW_IBAN })

    answer()
    await vi.waitFor(() => expect(auth.account?.email).toBe('late@example.com'))

    expect(auth.user?.iban).toBe(NEW_IBAN_SHOWN)
  })

  it('shows a waiting change on top of what the server says when the app starts', async () => {
    await auth.updateProfile({ iban: NEW_IBAN, name: 'Alicia' })
    queue.$reset()

    await open()
    await vi.waitFor(() => expect(auth.account?.iban).toBe(ME.iban))

    expect(auth.account?.name).toBe('Alice')
    expect(auth.user).toMatchObject({ iban: NEW_IBAN_SHOWN, name: 'Alicia' })
  })

  it('[SYNC-G-601] shows a refused change again once it is accepted after all', async () => {
    put.mockImplementationOnce(refused)
    await expect(auth.updateProfile({ iban: NEW_IBAN })).rejects.toThrow()
    expect(auth.user?.iban).toBe(ME.iban)

    put.mockResolvedValueOnce(okResponse({ objects: [] }))
    await useRetryRejection().retry(queue.rejections[0]!)

    expect(queue.rejections).toEqual([])
    expect(auth.user?.iban).toBe(NEW_IBAN_SHOWN)
  })

  it("[SYNC-G-106] doesn't put the user back after another tab signed them out", async () => {
    localStorage.clear()

    deliver({
      type: 'accepted',
      change: { method: 'PUT', path: PATH, body: { name: 'Alicia' } },
    })

    expect(auth.account?.name).toBe('Alicia')
    expect(localStorage).toHaveLength(0)
  })

  describe('with several tabs', () => {
    const change = { method: 'PUT' as const, path: PATH, body: { name: 'Al' } }

    it('[SYNC-G-901] tells the others about a change sent at once', async () => {
      put.mockResolvedValueOnce(okResponse({ objects: [] }))
      await auth.updateProfile({ name: 'Al' })

      expect(posted).toContainEqual({ type: 'accepted', change })
      expect(posted.at(-1)).toEqual({ type: 'changed' })
    })

    it('[SYNC-G-901] tells the others about a refusal of one sent at once', async () => {
      put.mockImplementationOnce(refused)
      await expect(auth.updateProfile({ name: 'Al' })).rejects.toThrow()

      expect(posted.at(-1)).toEqual({ type: 'changed' })
    })

    it('[SYNC-G-901] keeps a change the tab that sends got accepted', async () => {
      sender = false
      await auth.updateProfile({ name: 'Al' })
      expect(auth.user?.name).toBe('Al')

      deliver({ type: 'accepted', change })
      await clearAll()
      deliver({ type: 'changed' })
      await vi.waitFor(() => expect(queue.pendingList).toEqual([]))

      expect(auth.user?.name).toBe('Al')
    })

    it('[SYNC-G-901] leaves the user alone when it was about someone else', async () => {
      const cached = localStorage.getItem('tayaway_auth_user')

      deliver({ type: 'accepted', change: { ...change, path: '/users/bob' } })

      expect(auth.user?.name).toBe('Alice')
      expect(localStorage.getItem('tayaway_auth_user')).toBe(cached)
    })
  })
})
