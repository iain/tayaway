import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { makeEvent, okResponse } from '@/test/factories'
import { useEventsStore } from './events'
import { useObjectPoolStore } from './objectPool'
import { CommandQueuedError } from '@/stores/commandQueue'
import type { ObjectTypeMap } from '@/types/pool'
import { showingChange } from '@/test/fakeQueue'
import type { ApiResponse } from '@/api/client'

let enqueueImpl: () => Promise<ApiResponse<unknown>> = async () =>
  okResponse({ objects: [] })
const enqueueCalls: unknown[][] = []

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      enqueue: (...args: unknown[]) => {
        enqueueCalls.push(args.slice(0, 4))
        return showingChange(args, enqueueImpl)
      },
    }),
  }
})

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ currentUserId: 'user-1' }),
}))

const workspace = vi.hoisted(() => ({
  currentWorkspaceId: 'ws-1',
  currentWorkspace: null as { timezone: string } | null,
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => workspace,
}))

describe('events store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    enqueueImpl = async () => okResponse({ objects: [] })
    enqueueCalls.length = 0
    workspace.currentWorkspace = null
  })

  it('sends each change to its endpoint', async () => {
    useObjectPoolStore().importObjects([makeEvent()], {
      scope: Scope.workspace('test'),
    })
    const store = useEventsStore()

    const { eventId } = await store.createEvent({ name: 'Party' })
    await store.updateEvent('evt-1', { name: 'Renamed' })
    await store.deleteEvent('evt-1')

    expect(enqueueCalls.map((call) => call.slice(0, 2))).toEqual([
      ['POST', '/events'],
      ['PUT', '/events/evt-1'],
      ['DELETE', '/events/evt-1'],
    ])
    expect(enqueueCalls[0]![2]).toMatchObject({
      name: 'Party',
      id: eventId,
      workspace_id: 'ws-1',
    })
  })

  describe('createEvent', () => {
    it('inserts a temp event into the pool before the API call', async () => {
      const pool = useObjectPoolStore()
      const store = useEventsStore()

      let eventDuringCall: ObjectTypeMap['event'] | undefined
      enqueueImpl = async () => {
        eventDuringCall = pool.getAll('event')[0]
        return okResponse({ objects: [] })
      }

      const { eventId, workspaceId } = await store.createEvent({
        name: 'Beach Trip',
      })

      expect(eventDuringCall).toBeDefined()
      expect(eventDuringCall!.name).toBe('Beach Trip')
      expect(eventDuringCall!.id).toBe(eventId)
      expect(eventDuringCall!.workspaceId).toBe('ws-1')
      expect(workspaceId).toBe('ws-1')
      expect(eventDuringCall!.userId).toBe('user-1')
    })

    it('sets optional fields to null when not provided', async () => {
      const pool = useObjectPoolStore()
      const store = useEventsStore()

      let eventDuringCall: ObjectTypeMap['event'] | undefined
      enqueueImpl = async () => {
        eventDuringCall = pool.getAll('event')[0]
        return okResponse({ objects: [] })
      }

      await store.createEvent({ name: 'Minimal Event' })

      expect(eventDuringCall!.description).toBeNull()
      expect(eventDuringCall!.startDate).toBeNull()
      expect(eventDuringCall!.endDate).toBeNull()
      expect(eventDuringCall!.locationName).toBeNull()
      expect(eventDuringCall!.latitude).toBeNull()
      expect(eventDuringCall!.longitude).toBeNull()
    })

    it('keeps the temp event when request is queued offline', async () => {
      const pool = useObjectPoolStore()
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      const { eventId, queued } = await store.createEvent({
        name: 'Queued Event',
      })

      expect(queued).toBe(true)
      expect(pool.get('event', eventId)).toBeDefined()
    })

    it('removes the temp event on server error', async () => {
      const pool = useObjectPoolStore()
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(store.createEvent({ name: 'Fail Event' })).rejects.toThrow(
        'Server error'
      )

      expect(pool.getAll('event')).toHaveLength(0)
      expect(store.error).toBe('Failed to create event')
    })

    it("guesses the workspace's zone for an event without one", async () => {
      workspace.currentWorkspace = { timezone: 'Asia/Tokyo' }
      const store = useEventsStore()

      const { eventId } = await store.createEvent({ name: 'Party' })

      expect(useObjectPoolStore().get('event', eventId)).toMatchObject({
        timezone: 'Asia/Tokyo',
        attendanceIds: [],
      })
    })

    it('returns queued: false on success', async () => {
      const store = useEventsStore()

      const { queued } = await store.createEvent({ name: 'Success Event' })

      expect(queued).toBe(false)
    })
  })

  describe('updateEvent', () => {
    // A form sends every field; only the ones the user changed may reach
    // the server, or a concurrent edit to another field is undone
    it('[SYNC-G-502] sends only the fields the user changed', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [makeEvent({ name: 'Old Name', description: 'Same' })],
        { scope: Scope.workspace('test') }
      )
      enqueueCalls.length = 0
      enqueueImpl = async () => okResponse({ objects: [] })

      await useEventsStore().updateEvent('evt-1', {
        name: 'New Name',
        description: 'Same',
      })

      expect(enqueueCalls[0]![2]).toEqual({ name: 'New Name' })
    })

    it('sends nothing when nothing changed', async () => {
      useObjectPoolStore().importObjects([makeEvent({ name: 'Same' })], {
        scope: Scope.workspace('test'),
      })

      await useEventsStore().updateEvent('evt-1', {
        name: 'Same',
        description: undefined,
      })

      expect(enqueueCalls).toEqual([])
    })

    it('[SYNC-G-502] leaves unchanged dates out of a rename', async () => {
      useObjectPoolStore().importObjects(
        [makeEvent({ startDate: '2026-12-01', endDate: '2026-12-05' })],
        { scope: Scope.workspace('test') }
      )

      await useEventsStore().updateEvent('evt-1', {
        name: 'Renamed',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
      })

      const body = enqueueCalls[0]![2] as Record<string, unknown>
      expect([body.start_date, body.end_date]).toEqual([undefined, undefined])
    })

    // The server takes the dates as a pair and the location as one place
    it('sends both dates when only one of them changed', async () => {
      useObjectPoolStore().importObjects(
        [makeEvent({ startDate: '2026-12-01', endDate: '2026-12-05' })],
        { scope: Scope.workspace('test') }
      )
      enqueueCalls.length = 0

      await useEventsStore().updateEvent('evt-1', {
        name: 'Test Event',
        startDate: '2026-12-01',
        endDate: '2026-12-07',
      })

      expect(enqueueCalls[0]![2]).toEqual({
        start_date: '2026-12-01',
        end_date: '2026-12-07',
      })
    })

    it('sends the coordinates with a renamed location', async () => {
      useObjectPoolStore().importObjects(
        [makeEvent({ locationName: 'Cafe', latitude: 52.1, longitude: 4.3 })],
        { scope: Scope.workspace('test') }
      )
      enqueueCalls.length = 0

      await useEventsStore().updateEvent('evt-1', {
        name: 'Test Event',
        locationName: 'Cafe Rouge',
        latitude: 52.1,
        longitude: 4.3,
      })

      expect(enqueueCalls[0]![2]).toEqual({
        location_name: 'Cafe Rouge',
        latitude: 52.1,
        longitude: 4.3,
      })
    })

    it('sends the location name with moved coordinates', async () => {
      useObjectPoolStore().importObjects(
        [makeEvent({ locationName: 'Cafe', latitude: 52.1, longitude: 4.3 })],
        { scope: Scope.workspace('test') }
      )
      enqueueCalls.length = 0

      await useEventsStore().updateEvent('evt-1', {
        name: 'Test Event',
        locationName: 'Cafe',
        latitude: 52.2,
        longitude: 4.3,
      })

      expect(enqueueCalls[0]![2]).toEqual({
        location_name: 'Cafe',
        latitude: 52.2,
        longitude: 4.3,
      })
    })

    it('shows no location at once when it is removed', async () => {
      useObjectPoolStore().importObjects(
        [makeEvent({ locationName: 'Cafe', latitude: 52.1, longitude: 4.3 })],
        { scope: Scope.workspace('test') }
      )
      enqueueCalls.length = 0
      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await useEventsStore().updateEvent('evt-1', {
        name: 'Test Event',
        locationName: null,
        latitude: null,
        longitude: null,
      })

      expect(enqueueCalls[0]![2]).toEqual({
        location_name: null,
        latitude: null,
        longitude: null,
      })
      expect(useObjectPoolStore().get('event', 'evt-1')).toMatchObject({
        locationName: null,
        latitude: null,
        longitude: null,
      })
    })

    it('optimistically applies changes to the pool during the API call', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Old Name' })], {
        scope: Scope.workspace('test'),
      })
      const store = useEventsStore()

      let nameDuringCall: string | undefined
      enqueueImpl = async () => {
        nameDuringCall = pool.get('event', 'evt-1')?.name
        return okResponse({ objects: [] })
      }

      await store.updateEvent('evt-1', { name: 'New Name' })

      expect(nameDuringCall).toBe('New Name')
    })

    it('rolls back the optimistic update when the API call fails', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(
        store.updateEvent('evt-1', { name: 'Changed' })
      ).rejects.toThrow()

      expect(pool.get('event', 'evt-1')?.name).toBe('Original')
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(store.error).toBe('Failed to update event')
    })

    it('keeps pending update when queued offline', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.updateEvent('evt-1', { name: 'Changed' })

      expect(pool.get('event', 'evt-1')?.name).toBe('Changed')
      expect(pool.hasPending('event', 'evt-1')).toBe(true)
    })
  })

  describe('deleteEvent', () => {
    it('optimistically removes the event from the pool', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      const store = useEventsStore()

      let presentDuringCall: boolean | undefined
      enqueueImpl = async () => {
        presentDuringCall = pool.get('event', 'evt-1') !== undefined
        return okResponse({ objects: [] })
      }

      await store.deleteEvent('evt-1')

      expect(presentDuringCall).toBe(false)
      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    it('restores the event when the API call fails', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(store.deleteEvent('evt-1')).rejects.toThrow('Server error')

      expect(pool.get('event', 'evt-1')).toBeDefined()
      expect(store.error).toBe('Failed to delete event')
    })

    it('keeps the event removed when queued offline', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.deleteEvent('evt-1')

      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })
  })

  describe('$reset', () => {
    it('clears loading and error state', async () => {
      const store = useEventsStore()

      enqueueImpl = async () => {
        throw new Error('fail')
      }
      try {
        await store.createEvent({ name: 'x' })
      } catch {
        // expected
      }

      expect(store.error).toBe('Failed to create event')

      store.$reset()

      expect(store.loading).toBe(false)
      expect(store.error).toBeNull()
    })
  })
})
