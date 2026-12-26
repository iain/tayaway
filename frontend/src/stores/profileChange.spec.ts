// The user's own details while a change to them waits in the queue, with the
// real queue and its database
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { clearAll } from '@/api/commandDb'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import {
  setTabCoordinatorForTests,
  type TabMessage,
} from '@/api/tabCoordinator'
import { makeMember, okResponse } from '@/test/factories'

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/api/client', () => ({ rawApi: { get, put, post: vi.fn() } }))
vi.mock('@/api/poolPersistence', () => ({
  poolPersistence: { startPersisting: vi.fn(), stopPersisting: vi.fn() },
}))
vi.mock('./websocket', () => ({
  useWebSocketStore: () => ({
    state: 'disconnected',
    follows: () => false,
    connect: vi.fn(),
    setClientId: vi.fn(),
  }),
}))
const sessionExpired = vi.hoisted(() => ({ handleSessionExpired: vi.fn() }))
vi.mock('@/api/sessionExpired', () => sessionExpired)
vi.mock('@/router', () => ({ default: { push: vi.fn() } }))

import { useAuthStore } from './auth'
import { useCommandQueueStore } from './commandQueue'
import { useObjectPoolStore } from './objectPool'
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
    close()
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

  function close(): void {
    queue.$reset()
    auth.$dispose()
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

  it('[SYNC-G-408] sends what the user saw when that has changed since', async () => {
    useObjectPoolStore().importObjects(
      [makeMember({ id: 'm-1', userId: 'user-1', phoneNumber: '+31 6 3' })],
      { scope: Scope.personal() }
    )

    await auth.updateProfile(
      { phoneNumber: '+31 6 2', locationName: 'Texel' },
      { phoneNumber: '+31 6 1', locationName: '' }
    )

    expect(put.mock.calls[0]![2].syncBase.values).toEqual({
      phoneNumber: '+31 6 1',
      locationName: null,
    })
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

  it('takes over what the server made of the changed fields, and no others', async () => {
    const member = makeMember({
      userId: 'user-1',
      name: 'Alicia',
      phoneNumber: '+31 6 1234',
      locationName: null,
    })
    const colleague = makeMember({ id: 'other', userId: 'bob', name: 'Bob' })
    put.mockResolvedValueOnce(okResponse({ objects: [colleague, member] }))

    await auth.updateProfile({ name: 'Alicia', locationName: 'Nowhere' })

    expect(auth.user).toMatchObject({
      name: 'Alicia',
      // The answer to a repeat can be from before it changed again
      phoneNumber: null,
      // Ignored without an error
      locationName: null,
      iban: ME.iban,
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

  // The server forgets its answer after a while, and says only that it had
  // the change before
  it('asks for them again after an empty answer to a repeat', async () => {
    await auth.updateProfile({ name: 'Alicia' })
    vi.mocked(fetch).mockImplementation(async () =>
      Response.json({ ...ME, name: 'Changed since' })
    )

    put.mockResolvedValueOnce(okResponse({}))
    await sendQueue()

    expect(posted).toContainEqual({
      type: 'accepted',
      change: {
        userId: 'user-1',
        fields: { name: 'Alicia' },
        mayBeOutdated: true,
      },
    })
    await vi.waitFor(() => expect(auth.user?.name).toBe('Changed since'))
  })

  it('shows a waiting change on top of what the server says when the app starts', async () => {
    await auth.updateProfile({ iban: NEW_IBAN, name: 'Alicia' })
    close()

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

  it('fills in what is not cached once the server answers after a start offline', async () => {
    close()
    vi.useFakeTimers()
    vi.mocked(fetch).mockImplementationOnce(offline)

    setActivePinia(createPinia())
    auth = useAuthStore()
    queue = useCommandQueueStore()
    await auth.initialize()
    expect(auth.user?.iban).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5_000)
    vi.useRealTimers()

    expect(auth.user?.iban).toBe(ME.iban)
  })

  const FIRST = '2099-01-01T00:00:00Z'
  const LATER = '2099-01-02T00:00:00Z'

  it.each([
    ['asks again', 'newer than the change', [FIRST], LATER, 'Latest'],
    ['asks again', 'newer than one of them', [FIRST, LATER], LATER, 'Latest'],
    ['asks nothing', 'no newer than the change', [FIRST], FIRST, 'Accepted'],
  ])(
    '%s when the member that loads after a start is %s accepted during it',
    async (_asks, _newer, acceptedAt, updatedAt, shown) => {
      close()
      localStorage.removeItem('tayaway_auth_user')
      let answer = () => {}
      vi.mocked(fetch).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (answer = resolve))
        return Response.json({ ...ME, name: 'Latest' })
      })
      const opening = open()
      // The server's first answer, to a repeat
      for (const memberChangedAt of acceptedAt) {
        const fields = { name: 'Accepted' }
        const change = { userId: 'user-1', fields, memberChangedAt }
        deliver({ type: 'accepted', change })
      }
      answer()
      await opening
      expect(auth.user?.name).toBe('Accepted')
      vi.mocked(fetch).mockImplementation(async () =>
        Response.json({ ...ME, name: 'Latest' })
      )

      const member = makeMember({ userId: 'user-1', updatedAt })
      useObjectPoolStore().importObjects([member], { scope: Scope.personal() })
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(auth.user?.name).toBe(shown)
    }
  )

  describe('when they change on another device', () => {
    const member = makeMember({ userId: 'user-1', name: 'Alice' })

    function sync(updatedAt: string): void {
      const synced = { ...member, updatedAt }
      useObjectPoolStore().importObjects([synced], { scope: Scope.personal() })
    }

    function answersWith(changed: Partial<typeof ME>): void {
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ ...ME, ...changed })
      )
    }

    beforeEach(async () => {
      sync('2099-01-01T00:00:00Z')
      await nextTick()
      vi.mocked(fetch).mockClear()
    })

    it('asks for them again, also what others never see', async () => {
      answersWith({ name: 'Alicia', iban: NEW_IBAN_SHOWN })

      sync('2099-01-02T00:00:00Z')

      await vi.waitFor(() => expect(auth.user?.name).toBe('Alicia'))
      expect(auth.user?.iban).toBe(NEW_IBAN_SHOWN)
    })

    it.each([
      ['asks for them', 'changed', '2099-01-02T00:00:00Z', 1],
      ['asks nothing', 'is the same', '2099-01-01T00:00:00Z', 0],
    ])(
      '%s when their member left the pool and %s once it is back',
      async (_asks, _what, updatedAt, times) => {
        useObjectPoolStore().clearScope(Scope.personal())
        await nextTick()

        sync(updatedAt)
        await nextTick()

        expect(fetch).toHaveBeenCalledTimes(times)
      }
    )

    it('asks nothing when someone else changed theirs', async () => {
      const pool = useObjectPoolStore()
      for (const updatedAt of [
        '2099-01-02T00:00:00Z',
        '2099-01-03T00:00:00Z',
      ]) {
        const bob = makeMember({ id: 'other', userId: 'bob', updatedAt })
        pool.importObjects([bob], { scope: Scope.personal() })
        await nextTick()
      }

      expect(fetch).not.toHaveBeenCalled()
    })

    it('asks once more when they changed again before the answer', async () => {
      let answer = () => {}
      vi.mocked(fetch).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (answer = resolve))
        return Response.json({ ...ME, name: 'First' })
      })
      sync('2099-01-02T00:00:00Z')
      await nextTick()
      answersWith({ name: 'Second' })
      sync('2099-01-03T00:00:00Z')
      await nextTick()
      expect(fetch).toHaveBeenCalledOnce()

      answer()

      await vi.waitFor(() => expect(auth.user?.name).toBe('Second'))
    })

    it("asks once more also when the first answer can't be cached", async () => {
      vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
        throw new Error('Full')
      })
      answersWith({ name: 'First' })
      answersWith({ name: 'Second' })

      sync('2099-01-02T00:00:00Z')
      await nextTick()
      sync('2099-01-03T00:00:00Z')

      await vi.waitFor(() => expect(auth.user?.name).toBe('Second'))
    })

    it('asks again when an answer to a change is older than what is known', async () => {
      const first = { ...member, updatedAt: '2098-01-01T00:00:00Z' }
      put.mockResolvedValueOnce(okResponse({ objects: [first] }))
      vi.mocked(fetch).mockImplementation(async () =>
        Response.json({ ...ME, iban: 'NL02 •••• •••• 9999' })
      )

      await auth.updateProfile({ iban: NEW_IBAN })

      await vi.waitFor(() => expect(auth.user?.iban).toMatch(/9999$/))
    })

    it("asks again after an older answer also when that can't be cached", async () => {
      const setItem = vi
        .spyOn(localStorage, 'setItem')
        .mockImplementation(() => {
          throw new Error('Full')
        })
      const first = { ...member, updatedAt: '2098-01-01T00:00:00Z' }
      put.mockResolvedValueOnce(okResponse({ objects: [first] }))
      vi.mocked(fetch).mockImplementation(async () =>
        Response.json({ ...ME, iban: 'NL02 •••• •••• 9999' })
      )

      await auth.updateProfile({ iban: NEW_IBAN })

      await vi.waitFor(() => expect(auth.user?.iban).toMatch(/9999$/))
      setItem.mockRestore()
    })

    it('asks nothing when the answer to a change is the latest', async () => {
      const latest = { ...member, updatedAt: '2099-01-01T00:00:00Z' }
      put.mockResolvedValueOnce(okResponse({ objects: [latest] }))

      await auth.updateProfile({ iban: NEW_IBAN })
      await nextTick()

      expect(fetch).not.toHaveBeenCalled()
      expect(auth.user?.iban).toBe(NEW_IBAN_SHOWN)
    })

    it('ignores the answer to an earlier question', async () => {
      let answer = () => {}
      vi.mocked(fetch).mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (answer = resolve))
        return Response.json({ ...ME, name: 'Earlier' })
      })
      auth.checkSession()
      answersWith({ name: 'Later' })
      sync('2099-01-02T00:00:00Z')
      await vi.waitFor(() => expect(auth.user?.name).toBe('Later'))

      answer()
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(auth.user?.name).toBe('Later')
    })

    it('keeps asking until the server answers', async () => {
      vi.useFakeTimers()
      vi.mocked(fetch).mockImplementationOnce(offline)
      answersWith({ name: 'Alicia' })

      sync('2099-01-02T00:00:00Z')
      await vi.advanceTimersByTimeAsync(5_000)
      vi.useRealTimers()

      expect(auth.user?.name).toBe('Alicia')
    })

    // Changing the email address ends every session, and so does signing out.
    // Those say so themselves.
    it("doesn't take a refusal for a session that expired", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({}, { status: 401 }))

      sync('2099-01-02T00:00:00Z')
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(fetch).toHaveBeenCalledOnce()
      expect(sessionExpired.handleSessionExpired).not.toHaveBeenCalled()
      expect(auth.isAuthenticated).toBe(true)
    })
  })

  it("[SYNC-G-106] doesn't put the user back after another tab signed them out", async () => {
    localStorage.clear()

    deliver({
      type: 'accepted',
      change: { userId: 'user-1', fields: { name: 'Alicia' } },
    })

    expect(auth.account?.name).toBe('Alicia')
    expect(localStorage).toHaveLength(0)
  })

  describe('with several tabs', () => {
    const change = { userId: 'user-1', fields: { name: 'Al' } }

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

    it("doesn't overwrite what a tab that knows more has cached", async () => {
      const cache = JSON.parse(localStorage.getItem('tayaway_auth_user')!)
      cache.user.timezone = 'Europe/Paris'
      localStorage.setItem('tayaway_auth_user', JSON.stringify(cache))

      deliver({ type: 'accepted', change })

      const { user } = JSON.parse(localStorage.getItem('tayaway_auth_user')!)
      expect(user).toMatchObject({ name: 'Al', timezone: 'Europe/Paris' })
    })

    it('caches the user again when what was cached is too old', async () => {
      const cache = JSON.parse(localStorage.getItem('tayaway_auth_user')!)
      cache.cachedAt = 0
      localStorage.setItem('tayaway_auth_user', JSON.stringify(cache))

      deliver({ type: 'accepted', change })

      const { user } = JSON.parse(localStorage.getItem('tayaway_auth_user')!)
      expect(user.name).toBe('Al')
    })

    it("[SYNC-G-901] tells the others also when this tab can't cache it", async () => {
      const setItem = vi
        .spyOn(localStorage, 'setItem')
        .mockImplementation(() => {
          throw new Error('Full')
        })
      put.mockResolvedValueOnce(okResponse({ objects: [] }))
      await auth.updateProfile({ name: 'Al' })
      expect(setItem).toHaveBeenCalled()
      setItem.mockRestore()

      expect(posted).toContainEqual({ type: 'accepted', change })
    })

    it('[SYNC-G-901] keeps an accepted change while signing in again', async () => {
      get.mockImplementationOnce(async () => {
        deliver({ type: 'accepted', change })
        return { data: ME, status: 200 }
      })

      await auth.verifyToken('token')

      expect(auth.user?.name).toBe('Al')
    })

    it('[SYNC-G-601] tells the others of a refusal before it sends the rest', async () => {
      await auth.updateProfile({ name: 'Al' })
      await auth.updateProfile({ timezone: 'Europe/Paris' })
      await vi.waitFor(() => expect(queue.isProcessing).toBe(false))
      posted = []
      let postedBefore: TabMessage[] = []
      put.mockImplementationOnce(refused).mockImplementationOnce(async () => {
        postedBefore = [...posted]
        return okResponse({ objects: [] })
      })

      await queue.processQueue()

      expect(postedBefore).toContainEqual({ type: 'changed' })
    })

    it('[SYNC-G-901] leaves the user alone when it was about someone else', async () => {
      const cached = localStorage.getItem('tayaway_auth_user')

      deliver({ type: 'accepted', change: { ...change, userId: 'bob' } })

      expect(auth.user?.name).toBe('Alice')
      expect(localStorage.getItem('tayaway_auth_user')).toBe(cached)
    })
  })
})
