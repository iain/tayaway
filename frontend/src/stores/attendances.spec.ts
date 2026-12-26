import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAttendancesStore } from './attendances'
import { useObjectPoolStore } from './objectPool'
import { useWorkspaceStore } from './workspace'
import { CommandQueuedError } from '@/stores/commandQueue'
import { makeAttendance, makeGuest, okResponse } from '@/test/factories'
import { showingChange } from '@/test/fakeQueue'
import type { ApiResponse } from '@/api/client'
import type { ObjectTypeMap, PoolAttendance } from '@/types/pool'

let enqueueImpl: (
  method: string,
  path: string,
  body?: unknown
) => Promise<ApiResponse<unknown>> = async () => okResponse({ objects: [] })

const enqueueSpy = vi.fn()
const queueOptionsSpy = vi.fn()
const optimisticSpy = vi.fn()

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      enqueue: (...args: [string, string, ...unknown[]]) => {
        const [method, path, body, optimistic, options] = args
        enqueueSpy(method, path, body)
        queueOptionsSpy(options)
        optimisticSpy(optimistic)
        return showingChange(args, () => enqueueImpl(method, path, body))
      },
    }),
  }
})

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ currentUserId: 'user-1' }),
}))

describe('attendances store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.setItem('current_workspace_id', 'test')
    useWorkspaceStore().initialize(['test'])
    enqueueImpl = async () => okResponse({ objects: [] })
    enqueueSpy.mockClear()
    queueOptionsSpy.mockClear()
    optimisticSpy.mockClear()
  })

  function seed(...objects: ObjectTypeMap[keyof ObjectTypeMap][]) {
    useObjectPoolStore().importObjects(objects, {
      scope: Scope.workspace('test'),
    })
  }

  // A guest may go only while their host doesn't decline, and a member may
  // decline only while no guest of theirs goes: both can be refused for
  // someone else's change
  describe('[SYNC-G-508] changes that depend on other people', () => {
    function contested(): boolean {
      return queueOptionsSpy.mock.calls.at(-1)?.[0]?.contested === true
    }

    it('queues a guest going as not certain', async () => {
      await useAttendancesStore().upsertGuestAttendance('evt-1', 'test', {
        name: 'Sam',
      })

      expect(contested()).toBe(true)
    })

    it("queues a member's decline as not certain", async () => {
      await useAttendancesStore().submitMemberAttendance('evt-1', 'declined')

      expect(contested()).toBe(true)
    })

    it("queues a member going, and a guest's decline, as plain changes", async () => {
      const store = useAttendancesStore()
      await store.submitMemberAttendance('evt-1', 'going')
      expect(contested()).toBe(false)

      await store.upsertGuestAttendance('evt-1', 'test', {
        name: 'Sam',
        status: 'declined',
      })
      expect(contested()).toBe(false)
    })
  })

  describe('submitMemberAttendance', () => {
    it('creates a temp going attendance for the actor optimistically', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()

      let duringCall: ObjectTypeMap['attendance'] | undefined
      enqueueImpl = async () => {
        duringCall = pool.getAll('attendance')[0]
        return okResponse({ objects: [] })
      }

      const { attendanceId } = await store.submitMemberAttendance(
        'evt-1',
        'going',
        { days: ['2026-03-03', '2026-03-01'] }
      )

      expect(duringCall).toBeDefined()
      expect(duringCall!.id).toBe(attendanceId)
      expect(duringCall!.userId).toBe('user-1')
      expect(duringCall!.status).toBe('going')
      expect(duringCall!.days).toEqual(['2026-03-01', '2026-03-03'])
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({
          status: 'going',
          user_id: 'user-1',
          days: ['2026-03-01', '2026-03-03'],
        })
      )
    })

    it('updates the existing row in place, reusing its id', async () => {
      const store = useAttendancesStore()
      const pool = useObjectPoolStore()
      seed(makeAttendance({ id: 'att-9', eventId: 'evt-1', userId: 'user-1' }))

      let statusDuringCall: string | undefined
      enqueueImpl = async () => {
        statusDuringCall = pool.get('attendance', 'att-9')?.status
        return okResponse({ objects: [] })
      }

      const { attendanceId } = await store.submitMemberAttendance(
        'evt-1',
        'declined'
      )

      expect(attendanceId).toBe('att-9')
      expect(statusDuringCall).toBe('declined')
      expect(pool.getAll('attendance').length).toBe(1)
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({ id: 'att-9', status: 'declined' })
      )
    })

    it('keeps the days of someone who is going when no days were chosen', async () => {
      const pool = useObjectPoolStore()
      seed(
        makeAttendance({
          id: 'att-1',
          eventId: 'evt-1',
          userId: 'user-1',
          status: 'going',
          days: ['2026-07-02'],
        })
      )
      let shown: string[] | null | undefined
      enqueueImpl = async () => {
        shown = pool.get('attendance', 'att-1')?.days
        return okResponse({ objects: [] })
      }

      await useAttendancesStore().submitMemberAttendance('evt-1', 'going')

      expect(shown).toEqual(['2026-07-02'])
      // The days shown, for when the server has none to keep
      expect(enqueueSpy.mock.calls[0]![2]).toMatchObject({
        keep_days: true,
        days: ['2026-07-02'],
      })
    })

    it('leaves the days to the server for someone whose answer it may not know yet', async () => {
      await useAttendancesStore().submitMemberAttendance('evt-1', 'going')
      await useAttendancesStore().submitMemberAttendance('evt-1', 'going', {
        days: null,
        onBehalfOfUserId: 'user-2',
      })

      const [plain, chosen] = enqueueSpy.mock.calls.map((call) => call[2])
      expect(plain).toMatchObject({ keep_days: true })
      expect(chosen).not.toHaveProperty('keep_days')
    })

    it('drops days unless going', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()

      let duringCall: ObjectTypeMap['attendance'] | undefined
      enqueueImpl = async () => {
        duringCall = pool.getAll('attendance')[0]
        return okResponse({ objects: [] })
      }

      await store.submitMemberAttendance('evt-1', 'declined', {
        days: ['2026-03-01'],
      })

      expect(duringCall!.days).toBeNull()
    })

    it('files on behalf of another member with the actor as filer', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()

      let duringCall: ObjectTypeMap['attendance'] | undefined
      enqueueImpl = async () => {
        duringCall = pool.getAll('attendance')[0]
        return okResponse({ objects: [] })
      }

      await store.submitMemberAttendance('evt-1', 'going', {
        onBehalfOfUserId: 'user-2',
      })

      expect(duringCall!.userId).toBe('user-2')
      expect(duringCall!.createdByUserId).toBe('user-1')
    })

    it('removes a differently-id-d temp when the server kept an existing row', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()

      enqueueImpl = async () =>
        okResponse({
          objects: [
            makeAttendance({ id: 'server-1', eventId: 'evt-1' }),
          ] as ObjectTypeMap['attendance'][],
        })

      const { attendanceId } = await store.submitMemberAttendance(
        'evt-1',
        'going'
      )

      expect(attendanceId).not.toBe('server-1')
      expect(pool.get('attendance', attendanceId)).toBeUndefined()
    })

    // What the server answers a repeat whose outcome it no longer has
    it('is saved when the answer holds no objects', async () => {
      enqueueImpl = async () => okResponse({})

      const { queued } = await useAttendancesStore().submitMemberAttendance(
        'evt-1',
        'going'
      )

      expect(queued).toBe(false)
    })

    it('keeps the temp when queued offline', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      const { attendanceId, queued } = await store.submitMemberAttendance(
        'evt-1',
        'going'
      )

      expect(queued).toBe(true)
      expect(pool.get('attendance', attendanceId)).toBeDefined()
    })
  })

  describe('upsertGuestAttendance', () => {
    it('creates guest and attendance temps together for a new named guest', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()

      let guestDuring: ObjectTypeMap['guest'] | undefined
      let attendanceDuring: ObjectTypeMap['attendance'] | undefined
      enqueueImpl = async () => {
        guestDuring = pool.getAll('guest')[0]
        attendanceDuring = pool.getAll('attendance')[0]
        return okResponse({ objects: [] })
      }

      await store.upsertGuestAttendance('evt-1', 'ws-1', {
        name: 'Emma',
        days: ['2026-03-02'],
      })

      expect(guestDuring!.name).toBe('Emma')
      expect(guestDuring!.workspaceId).toBe('ws-1')
      expect(attendanceDuring!.guestId).toBe(guestDuring!.id)
      expect(attendanceDuring!.userId).toBeNull()
      expect(attendanceDuring!.hostUserId).toBe('user-1')
      expect(attendanceDuring!.status).toBe('going')
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({
          status: 'going',
          days: ['2026-03-02'],
          guest: { id: guestDuring!.id, name: 'Emma' },
        })
      )
    })

    it('revives an existing guest row via update instead of a temp', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()
      seed(
        makeGuest({ id: 'guest-7', name: 'Nora' }),
        makeAttendance({
          id: 'att-7',
          eventId: 'evt-1',
          userId: null,
          guestId: 'guest-7',
          hostUserId: 'user-2',
          status: 'declined',
        })
      )

      let statusDuringCall: string | undefined
      enqueueImpl = async () => {
        statusDuringCall = pool.get('attendance', 'att-7')?.status
        return okResponse({ objects: [] })
      }

      const { attendanceId } = await store.upsertGuestAttendance(
        'evt-1',
        'ws-1',
        { guestId: 'guest-7' }
      )

      expect(attendanceId).toBe('att-7')
      expect(statusDuringCall).toBe('going')
      expect(pool.getAll('attendance').length).toBe(1)
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({ id: 'att-7', guest_id: 'guest-7' })
      )
    })
  })

  describe('[SYNC-G-408] an editor that stayed open', () => {
    const seen = makeAttendance({
      id: 'att-7',
      eventId: 'evt-1',
      userId: null,
      guestId: 'guest-7',
      hostUserId: 'user-2',
      status: 'going',
      days: ['2026-07-01', '2026-07-02'],
    })
    const save = (options: {
      days: string[] | null
      hostUserId: string
      seen?: PoolAttendance
    }) =>
      useAttendancesStore().upsertGuestAttendance('evt-1', 'ws-1', {
        guestId: 'guest-7',
        seen,
        ...options,
      })
    const sentBody = () => enqueueSpy.mock.calls[0]![2]

    beforeEach(() => {
      // Someone else moved the guest and changed their days since
      seed(makeGuest({ id: 'guest-7', name: 'Nora' }), {
        ...seen,
        hostUserId: 'user-3',
        days: ['2026-07-02'],
      })
      enqueueImpl = async () => okResponse({ objects: [] })
    })

    it('leaves the host alone when only the days changed', async () => {
      await save({ days: ['2026-07-01'], hostUserId: 'user-2' })

      expect(sentBody()).toMatchObject({ days: ['2026-07-01'] })
      expect(sentBody()).not.toHaveProperty('host_user_id')
      expect(sentBody()).not.toHaveProperty('keep_days')
    })

    it('leaves the days alone when only the host changed', async () => {
      await save({
        days: ['2026-07-02', '2026-07-01'],
        hostUserId: 'user-4',
      })

      expect(sentBody()).toMatchObject({
        host_user_id: 'user-4',
        keep_days: true,
      })
    })

    it('sends nothing when nothing changed', async () => {
      await save({ days: seen.days, hostUserId: 'user-2' })

      expect(enqueueSpy).not.toHaveBeenCalled()
    })

    it('confirms someone whose answer was cleared meanwhile', async () => {
      seed({ ...seen, status: 'pending', days: null, updatedAt: '2030-01-01' })

      await save({ days: seen.days, hostUserId: 'user-2' })

      expect(sentBody()).toMatchObject({ status: 'going', days: seen.days })
    })

    it("chooses the days of someone who hadn't answered yet", async () => {
      await save({
        days: null,
        hostUserId: 'user-2',
        seen: { ...seen, status: 'pending', days: null },
      })

      expect(sentBody()).toMatchObject({ status: 'going', days: null })
      expect(sentBody()).not.toHaveProperty('keep_days')
    })

    it('says which values its user saw', async () => {
      await save({ days: ['2026-07-01'], hostUserId: 'user-2' })

      expect(optimisticSpy.mock.calls[0]![0].base).toEqual({
        status: 'going',
        days: seen.days,
      })
    })
  })

  describe('removeGuest', () => {
    it('flips the guest row to declined — same verb, no delete', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()
      seed(
        makeAttendance({
          id: 'att-7',
          eventId: 'evt-1',
          userId: null,
          guestId: 'guest-7',
          hostUserId: 'user-1',
          status: 'going',
          days: ['2026-03-01'],
        })
      )

      let duringCall: ObjectTypeMap['attendance'] | undefined
      enqueueImpl = async () => {
        duringCall = pool.get('attendance', 'att-7')
        return okResponse({ objects: [] })
      }

      await store.removeGuest('evt-1', 'att-7')

      expect(duringCall?.status).toBe('declined')
      expect(duringCall?.days).toBeNull()
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({
          id: 'att-7',
          guest_id: 'guest-7',
          status: 'declined',
        })
      )
    })
  })

  describe('resetToPending', () => {
    it('reverts member and guest rows to pending with days cleared', async () => {
      const pool = useObjectPoolStore()
      const store = useAttendancesStore()
      seed(
        makeAttendance({
          id: 'att-1',
          eventId: 'evt-1',
          userId: 'user-2',
          status: 'going',
          days: ['2026-03-01'],
        }),
        makeAttendance({
          id: 'att-2',
          eventId: 'evt-1',
          userId: null,
          guestId: 'guest-7',
          hostUserId: 'user-2',
          status: 'going',
        })
      )

      const statusDuring: Record<string, string | undefined> = {}
      enqueueImpl = async (_method, _path, body) => {
        const id = (body as { id: string }).id
        statusDuring[id] = pool.get('attendance', id)?.status
        return okResponse({ objects: [] })
      }

      await store.resetToPending('evt-1', pool.get('attendance', 'att-1')!)
      await store.resetToPending('evt-1', pool.get('attendance', 'att-2')!)

      expect(statusDuring['att-1']).toBe('pending')
      expect(statusDuring['att-2']).toBe('pending')
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({
          id: 'att-1',
          user_id: 'user-2',
          status: 'pending',
        })
      )
      expect(enqueueSpy).toHaveBeenCalledWith(
        'POST',
        '/events/evt-1/attendances',
        expect.objectContaining({
          id: 'att-2',
          guest_id: 'guest-7',
          status: 'pending',
        })
      )
    })
  })
})
