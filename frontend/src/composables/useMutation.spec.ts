import { Scope } from '@/api/scope'
import { countSessionEnd } from '@/api/signIns'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useMutation } from './useMutation'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import { CommandQueuedError } from '@/stores/commandQueue'
import type { ObjectTypeMap } from '@/types/pool'
import type { ApiResponse } from '@/api/client'

function makeEvent(
  overrides: Partial<ObjectTypeMap['event']> = {}
): ObjectTypeMap['event'] {
  return {
    id: 'evt-1',
    objectType: 'event',
    name: 'Test Event',
    description: null,
    startDate: null,
    endDate: null,
    locationName: null,
    latitude: null,
    longitude: null,
    timezone: 'Europe/Amsterdam',
    workspaceId: 'ws-1',
    userId: 'user-1',
    datePollId: null,
    attendanceIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function okResponse<T>(data: T): ApiResponse<T> {
  return { data, status: 200 }
}

// An enqueue that stores the command (running onStored), lets the test
// look at what is shown, then gets a server error
function enqueueStoredThenRefused(whileStored: () => void): void {
  enqueueMock.mockImplementationOnce(
    async (
      _method,
      _path,
      _body,
      _optimistic,
      options: { onStored?: () => void } = {}
    ) => {
      options.onStored?.()
      whileStored()
      throw new Error('Server error')
    }
  )
}

// Mock commandQueue — useMutation only needs the enqueue facade it hands
// to fn(); linkage tests assert on the optimistic ref threaded into it.
const enqueueMock = vi.hoisted(() => vi.fn())

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({ enqueue: enqueueMock }),
  }
})

describe('useMutation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    enqueueMock.mockReset()
  })

  describe('mutate', () => {
    it('returns data on success', async () => {
      const { mutate, loading, error } = useMutation()

      const result = await mutate('fail msg', async () =>
        okResponse({ ok: true })
      )

      expect(result).toEqual({ queued: false, data: { ok: true } })
      expect(loading.value).toBe(false)
      expect(error.value).toBeNull()
    })

    it('returns queued result on CommandQueuedError', async () => {
      const { mutate, loading, error } = useMutation()

      const result = await mutate('fail msg', async () => {
        throw new CommandQueuedError()
      })

      expect(result).toEqual({ queued: true })
      expect(loading.value).toBe(false)
      expect(error.value).toBeNull()
    })

    it('sets error message and rethrows on server error', async () => {
      const { mutate, error } = useMutation()
      const serverError = new Error('500 Internal Server Error')

      await expect(
        mutate('Something went wrong', async () => {
          throw serverError
        })
      ).rejects.toThrow(serverError)

      expect(error.value).toBe('Something went wrong')
    })

    it('sets loading during execution', async () => {
      const { mutate, loading } = useMutation()
      let loadingDuringCall = false

      await mutate('fail', async () => {
        loadingDuringCall = loading.value
        return okResponse(null)
      })

      expect(loadingDuringCall).toBe(true)
      expect(loading.value).toBe(false)
    })
  })

  // What the user sees must survive closing the app at once, so the change
  // shows only after the queue has stored its command
  describe('[SYNC-G-101] store, then show', () => {
    // An enqueue that stores the command when `store` is called, then
    // leaves it queued
    function enqueueStoredLater(): { store: () => void } {
      const control = { store: () => {} }
      enqueueMock.mockImplementation(
        (
          _method,
          _path,
          _body,
          _optimistic,
          options: { onStored?: () => void } = {}
        ) =>
          new Promise((_resolve, reject) => {
            control.store = () => {
              options.onStored?.()
              reject(new CommandQueuedError())
            }
          })
      )
      return control
    }

    it('[SYNC-G-101] shows a created object only once its command is stored', async () => {
      const queue = enqueueStoredLater()
      const pool = useObjectPoolStore()
      const { create } = useMutation()

      const creating = create('fail', makeEvent({ id: 'temp-1' }), (q) =>
        q.enqueue('POST', '/api/events', {})
      )
      await Promise.resolve()
      expect(pool.get('event', 'temp-1')).toBeUndefined()

      queue.store()
      await creating
      expect(pool.get('event', 'temp-1')).toBeDefined()
    })

    it('[SYNC-G-101] shows an update only once its command is stored', async () => {
      const queue = enqueueStoredLater()
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('ws-1'),
      })
      const { update } = useMutation()

      const updating = update(
        'fail',
        'event',
        'evt-1',
        { name: 'Renamed' },
        (q) => q.enqueue('PUT', '/api/events/evt-1', { name: 'Renamed' })
      )
      await Promise.resolve()
      expect(pool.get('event', 'evt-1')?.name).toBe('Original')

      queue.store()
      await updating
      expect(pool.get('event', 'evt-1')?.name).toBe('Renamed')
    })

    it('[SYNC-G-101] removes a deleted object only once its command is stored', async () => {
      const queue = enqueueStoredLater()
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      const { destroy } = useMutation()

      const deleting = destroy('fail', 'event', 'evt-1', (q) =>
        q.enqueue('DELETE', '/api/events/evt-1')
      )
      await Promise.resolve()
      expect(pool.get('event', 'evt-1')).toBeDefined()

      queue.store()
      await deleting
      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })
  })

  describe('loading', () => {
    const helpers = {
      create: (m: ReturnType<typeof useMutation>, fn: () => Promise<never>) =>
        m.create('fail', makeEvent({ id: 'temp-1' }), fn),
      update: (m: ReturnType<typeof useMutation>, fn: () => Promise<never>) =>
        m.update('fail', 'event', 'evt-1', { name: 'Renamed' }, fn),
      destroy: (m: ReturnType<typeof useMutation>, fn: () => Promise<never>) =>
        m.destroy('fail', 'event', 'evt-1', fn),
    }

    it.each(Object.keys(helpers) as (keyof typeof helpers)[])(
      'is loading only while %s runs, whether it succeeds or fails',
      async (name) => {
        useObjectPoolStore().importObjects([makeEvent()], {
          scope: Scope.workspace('ws-1'),
        })
        const mutation = useMutation()
        const seen: boolean[] = [mutation.loading.value]

        await helpers[name](mutation, async () => {
          seen.push(mutation.loading.value)
          return okResponse(null) as never
        })
        seen.push(mutation.loading.value)
        await expect(
          helpers[name](mutation, async () => {
            seen.push(mutation.loading.value)
            throw new Error('Server error')
          })
        ).rejects.toThrow('Server error')
        seen.push(mutation.loading.value)

        expect(seen).toEqual([false, true, false, true, false])
      }
    )
  })

  describe('create', () => {
    it('inserts temp object into pool then returns data on success', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const temp = makeEvent({ id: 'temp-1', name: 'New Event' })

      const result = await create('fail', temp, async () =>
        okResponse({ id: 'real-1' })
      )

      expect(result).toEqual({ queued: false, data: { id: 'real-1' } })
      // Temp object is in pool (server response would normally replace it)
      expect(pool.get('event', 'temp-1')?.name).toBe('New Event')
    })

    it('[SYNC-G-315] shows a created object in the scopes it is given', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const scopes = [Scope.personal(), Scope.workspace('ws-new')]

      await create(
        'fail',
        makeEvent({ id: 'temp-1' }),
        async () => okResponse(null),
        { scopes }
      )

      expect(pool.scopesOf('temp-1')).toEqual(scopes)
      expect(pool.isTemp('temp-1')).toBe(true)
    })

    it('[SYNC-G-402] marks temp object with isTemp flag so it survives replaceObjects during sync', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const temp = makeEvent({ id: 'temp-1', name: 'Queued Event' })

      await create('fail', temp, async () => okResponse({ id: 'real-1' }))

      // Simulate a full sync that replaces all objects without the temp ID
      pool.replaceScope(Scope.workspace('ws-1'), [
        makeEvent({ id: 'other-1', name: 'Server Event' }),
      ])

      // Temp object must survive the sync because it was flagged as isTemp
      expect(pool.get('event', 'temp-1')?.name).toBe('Queued Event')
    })

    it('keeps temp object on CommandQueuedError', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const temp = makeEvent({ id: 'temp-1' })

      const result = await create('fail', temp, async () => {
        throw new CommandQueuedError()
      })

      expect(result).toEqual({ queued: true })
      expect(pool.get('event', 'temp-1')).toBeDefined()
    })

    it('inserts every temp object and rolls them all back on server error when given an array', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const temps = [
        makeEvent({ id: 'temp-1', name: 'One' }),
        makeEvent({ id: 'temp-2', name: 'Two' }),
      ]

      enqueueStoredThenRefused(() => {
        expect(pool.get('event', 'temp-1')).toBeDefined()
        expect(pool.get('event', 'temp-2')).toBeDefined()
      })

      await expect(
        create('fail', temps, (q) => q.enqueue('POST', '/api/events', {}))
      ).rejects.toThrow('Server error')

      expect(pool.get('event', 'temp-1')).toBeUndefined()
      expect(pool.get('event', 'temp-2')).toBeUndefined()
    })

    it('removes temp object on server error', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const temp = makeEvent({ id: 'temp-1' })

      enqueueStoredThenRefused(() => {
        expect(pool.get('event', 'temp-1')).toBeDefined()
      })

      await expect(
        create('fail', temp, (q) => q.enqueue('POST', '/api/events', {}))
      ).rejects.toThrow('Server error')

      expect(pool.get('event', 'temp-1')).toBeUndefined()
    })
  })

  describe('update', () => {
    it('adds pending update and returns data on success', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      // Once stored, while the request is in flight, the update is visible
      let nameDuringCall: string | undefined
      enqueueMock.mockImplementationOnce(
        async (
          _method,
          _path,
          _body,
          _optimistic,
          options: { onStored?: () => void } = {}
        ) => {
          options.onStored?.()
          nameDuringCall = pool.get('event', 'evt-1')?.name
          return okResponse(null)
        }
      )
      const result = await update(
        'fail',
        'event',
        'evt-1',
        { name: 'Updated' },
        (q) => q.enqueue('PUT', '/api/events/evt-1', { name: 'Updated' })
      )

      expect(nameDuringCall).toBe('Updated')
      expect(result).toEqual({ queued: false, data: null })
    })

    // importObjects only clears overlays the server response postdates; a
    // client clock running ahead of the server defeats that, and the stale
    // overlay then masks other users' edits. A direct success IS the
    // confirmation of this change, so the overlay is dropped explicitly.
    it('clears the pending overlay on success even when the client clock is ahead of the server', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      enqueueMock.mockImplementationOnce(
        async (
          _method,
          _path,
          _body,
          _optimistic,
          options: { onStored?: () => void } = {}
        ) => {
          options.onStored?.()
          // The command queue imports the server confirmation before enqueue
          // resolves; its updatedAt (server clock) trails the client's
          // Date.now()
          pool.importObjects(
            [
              makeEvent({
                name: 'Updated',
                updatedAt: '2026-01-02T00:00:00.000Z',
              }),
            ],
            { scope: Scope.workspace('test') }
          )
          return okResponse(null)
        }
      )
      await update('fail', 'event', 'evt-1', { name: 'Updated' }, (q) =>
        q.enqueue('PUT', '/api/events/evt-1', { name: 'Updated' })
      )

      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(pool.get('event', 'evt-1')?.name).toBe('Updated')
    })

    it('keeps pending update on CommandQueuedError', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      await update('fail', 'event', 'evt-1', { name: 'Pending' }, async () => {
        throw new CommandQueuedError()
      })

      expect(pool.get('event', 'evt-1')?.name).toBe('Pending')
      expect(pool.hasPending('event', 'evt-1')).toBe(true)
    })

    it('rolls back pending update on server error', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      await expect(
        update('fail', 'event', 'evt-1', { name: 'Bad Update' }, async () => {
          throw new Error('Validation error')
        })
      ).rejects.toThrow('Validation error')

      expect(pool.get('event', 'evt-1')?.name).toBe('Original')
      expect(pool.hasPending('event', 'evt-1')).toBe(false)
    })
  })

  // The rollback linkage rides into enqueue as an argument so it is
  // persisted atomically with the command row — registering it after the
  // fact left a window where a raced replay could permanently fail with no
  // linkage to roll back.
  describe('optimistic rollback linkage', () => {
    it('threads create rollback linkage into enqueue', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const { create } = useMutation()
      const temp = makeEvent({ id: 'temp-1' })

      const result = await create('fail', temp, (q) =>
        q.enqueue('POST', '/api/events', { name: 'X' })
      )

      expect(result).toEqual({ queued: true })
      expect(enqueueMock).toHaveBeenCalledWith(
        'POST',
        '/api/events',
        { name: 'X' },
        {
          kind: 'create',
          objectType: 'event',
          objectId: 'temp-1',
          object: temp,
          scopes: [Scope.workspace('ws-1')],
        },
        { onStored: expect.any(Function) }
      )
    })

    it('[SYNC-G-101] stores what it created and where with the command, so the queue can show it again', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const { create } = useMutation()
      const scopes = [Scope.workspace('ws-1'), Scope.personal()]

      await create(
        'fail',
        makeEvent({ id: 'temp-1', name: 'Made offline' }),
        (q) => q.enqueue('POST', '/api/events', { name: 'Made offline' }),
        { scopes }
      )

      const ref = enqueueMock.mock.calls[0]![3]
      expect(ref).toMatchObject({
        object: { id: 'temp-1', name: 'Made offline' },
        scopes,
      })
      expect(() => structuredClone(ref)).not.toThrow()
    })

    it('[SYNC-G-108] stores the scope a created object is filed in, so the queue can show it again before a workspace is chosen', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      useWorkspaceStore().currentWorkspaceId = 'ws-1'
      const { create } = useMutation()

      await create(
        'fail',
        makeEvent({ id: 'temp-1', workspaceId: null as unknown as string }),
        (q) => q.enqueue('POST', '/api/events', {})
      )

      const ref = enqueueMock.mock.calls[0]![3]
      expect(ref).toMatchObject({ scopes: [Scope.workspace('ws-1')] })
    })

    it('threads one create linkage per temp object when given an array', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const { create } = useMutation()
      const temps = [makeEvent({ id: 'temp-1' }), makeEvent({ id: 'temp-2' })]

      await create('fail', temps, (q) =>
        q.enqueue('POST', '/api/events', { name: 'X' })
      )

      expect(enqueueMock).toHaveBeenCalledWith(
        'POST',
        '/api/events',
        { name: 'X' },
        [
          {
            kind: 'create',
            objectType: 'event',
            objectId: 'temp-1',
            object: temps[0],
            scopes: [Scope.workspace('ws-1')],
          },
          {
            kind: 'create',
            objectType: 'event',
            objectId: 'temp-2',
            object: temps[1],
            scopes: [Scope.workspace('ws-1')],
          },
        ],
        { onStored: expect.any(Function) }
      )
    })

    it('threads update rollback linkage carrying the live pending overlay', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      await update('fail', 'event', 'evt-1', { name: 'Pending' }, (q) =>
        q.enqueue('PUT', '/api/events/evt-1', { name: 'Pending' })
      )

      expect(enqueueMock).toHaveBeenCalledWith(
        'PUT',
        '/api/events/evt-1',
        { name: 'Pending' },
        expect.objectContaining({
          kind: 'update',
          objectType: 'event',
          objectId: 'evt-1',
          pendingId: expect.any(String),
        }),
        { onStored: expect.any(Function) }
      )
      // The linked pendingId is the live overlay: removing it rolls back
      const { pendingId } = enqueueMock.mock.calls[0]![3] as {
        pendingId: string
      }
      pool.removePending(pendingId)
      expect(pool.get('event', 'evt-1')?.name).toBe('Original')
    })

    it('[SYNC-G-408] records the change as a named intent with the values the user saw', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      await update('fail', 'event', 'evt-1', { name: 'Renamed' }, (q) =>
        q.enqueue('PUT', '/api/events/evt-1', { name: 'Renamed' })
      )

      expect(enqueueMock.mock.calls[0]![3]).toMatchObject({
        intent: { name: 'event.update', args: { name: 'Renamed' } },
        base: { name: 'Original' },
      })
      expect(() => structuredClone(enqueueMock.mock.calls[0]![3])).not.toThrow()
    })

    it('[SYNC-G-101] stores the overlay with the command, so the queue can show it again', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const { update } = useMutation()

      await update('fail', 'event', 'evt-1', { name: 'Renamed' }, (q) =>
        q.enqueue('PUT', '/api/events/evt-1', { name: 'Renamed' })
      )

      expect(enqueueMock.mock.calls[0]![3]).toMatchObject({
        overlay: { changes: { name: 'Renamed' } },
      })
    })

    it('threads destroy rollback linkage that survives structured clone', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Doomed' })], {
        scope: Scope.workspace('test'),
      })
      const { destroy } = useMutation()

      await destroy('fail', 'event', 'evt-1', (q) =>
        q.enqueue('DELETE', '/api/events/evt-1')
      )

      const ref = enqueueMock.mock.calls[0]![3] as {
        kind: string
        removed: { object: { id: string; name: string } }[]
      }
      expect(ref.kind).toBe('destroy')
      expect(ref.removed[0]!.object).toMatchObject({
        id: 'evt-1',
        name: 'Doomed',
      })
      // The ref is persisted into IndexedDB, which structured-clones it —
      // Vue reactive proxies are not cloneable, so the entries must be raw.
      expect(() => structuredClone(ref)).not.toThrow()
    })
  })

  describe('destroy', () => {
    it("[SYNC-G-106] doesn't bring an object back for the next user when it fails late", async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('ws-1') })
      const { destroy } = useMutation()

      const deleting = destroy('fail', 'event', 'evt-1', async () => {
        pool.$reset()
        countSessionEnd()
        throw new Error('Refused')
      })

      await expect(deleting).rejects.toThrow('Refused')
      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    it('removes object from pool and returns data on success', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      const { destroy } = useMutation()

      const result = await destroy('fail', 'event', 'evt-1', async () =>
        okResponse(null)
      )

      expect(result).toEqual({ queued: false, data: null })
      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    it('keeps object removed on CommandQueuedError', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent()], { scope: Scope.workspace('test') })
      const { destroy } = useMutation()

      await destroy('fail', 'event', 'evt-1', async () => {
        throw new CommandQueuedError()
      })

      expect(pool.get('event', 'evt-1')).toBeUndefined()
    })

    it('restores object on server error', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeEvent({ name: 'Keep Me' })], {
        scope: Scope.workspace('test'),
      })
      const { destroy } = useMutation()

      enqueueStoredThenRefused(() => {
        expect(pool.get('event', 'evt-1')).toBeUndefined()
      })

      await expect(
        destroy('fail', 'event', 'evt-1', (q) =>
          q.enqueue('DELETE', '/api/events/evt-1')
        )
      ).rejects.toThrow('Server error')

      expect(pool.get('event', 'evt-1')?.name).toBe('Keep Me')
    })

    it('does not restore if object was not in pool', async () => {
      const pool = useObjectPoolStore()
      const { destroy } = useMutation()

      await expect(
        destroy('fail', 'event', 'nonexistent', async () => {
          throw new Error('Not found')
        })
      ).rejects.toThrow('Not found')

      expect(pool.get('event', 'nonexistent')).toBeUndefined()
    })

    describe('cascade behaviour', () => {
      function makeTaskList(
        overrides: Partial<ObjectTypeMap['taskList']> = {}
      ): ObjectTypeMap['taskList'] {
        return {
          id: 'list-1',
          objectType: 'taskList',
          workspaceId: 'ws-1',
          userId: 'user-1',
          name: 'Shopping',
          position: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          ...overrides,
        }
      }

      function makeTaskItem(
        overrides: Partial<ObjectTypeMap['taskItem']> = {}
      ): ObjectTypeMap['taskItem'] {
        return {
          id: 'item-1',
          objectType: 'taskItem',
          taskListId: 'list-1',
          userId: null,
          content: 'Milk',
          completedAt: null,
          position: 1,
          due: null,
          showWithoutTime: false,
          assigneeUserId: null,
          completedByUserId: null,
          recurrenceRules: null,
          repeatFrom: null,
          description: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          ...overrides,
        }
      }

      it('[SYNC-G-202] removes child objects from the pool once stored, before the API call', async () => {
        const pool = useObjectPoolStore()
        pool.importObjects(
          [
            makeTaskList(),
            makeTaskItem({ id: 'item-1', taskListId: 'list-1' }),
            makeTaskItem({ id: 'item-2', taskListId: 'list-1' }),
          ],
          { scope: Scope.workspace('test') }
        )
        const { destroy } = useMutation()

        let item1DuringCall: boolean | undefined
        let item2DuringCall: boolean | undefined
        enqueueMock.mockImplementationOnce(
          async (
            _method,
            _path,
            _body,
            _optimistic,
            options: { onStored?: () => void } = {}
          ) => {
            options.onStored?.()
            item1DuringCall = pool.get('taskItem', 'item-1') !== undefined
            item2DuringCall = pool.get('taskItem', 'item-2') !== undefined
            return okResponse(null)
          }
        )
        await destroy('fail', 'taskList', 'list-1', (q) =>
          q.enqueue('DELETE', '/api/task-lists/list-1')
        )

        expect(item1DuringCall).toBe(false)
        expect(item2DuringCall).toBe(false)
        expect(pool.get('taskItem', 'item-1')).toBeUndefined()
        expect(pool.get('taskItem', 'item-2')).toBeUndefined()
      })

      it('does not remove child objects belonging to a different parent', async () => {
        const pool = useObjectPoolStore()
        pool.importObjects(
          [
            makeTaskList({ id: 'list-1' }),
            makeTaskList({ id: 'list-2' }),
            makeTaskItem({ id: 'item-1', taskListId: 'list-1' }),
            makeTaskItem({ id: 'item-2', taskListId: 'list-2' }),
          ],
          { scope: Scope.workspace('test') }
        )
        const { destroy } = useMutation()

        await destroy('fail', 'taskList', 'list-1', async () =>
          okResponse(null)
        )

        expect(pool.get('taskList', 'list-2')).toBeDefined()
        expect(pool.get('taskItem', 'item-2')).toBeDefined()
      })

      it('restores all children on server error', async () => {
        const pool = useObjectPoolStore()
        pool.importObjects(
          [
            makeTaskList(),
            makeTaskItem({ id: 'item-1', taskListId: 'list-1' }),
            makeTaskItem({ id: 'item-2', taskListId: 'list-1' }),
          ],
          { scope: Scope.workspace('test') }
        )
        const { destroy } = useMutation()

        await expect(
          destroy('fail', 'taskList', 'list-1', async () => {
            throw new Error('Server error')
          })
        ).rejects.toThrow('Server error')

        expect(pool.get('taskList', 'list-1')).toBeDefined()
        expect(pool.get('taskItem', 'item-1')).toBeDefined()
        expect(pool.get('taskItem', 'item-2')).toBeDefined()
      })

      it('keeps children removed when queued offline', async () => {
        const pool = useObjectPoolStore()
        pool.importObjects(
          [
            makeTaskList(),
            makeTaskItem({ id: 'item-1', taskListId: 'list-1' }),
          ],
          { scope: Scope.workspace('test') }
        )
        const { destroy } = useMutation()

        const result = await destroy('fail', 'taskList', 'list-1', async () => {
          throw new CommandQueuedError()
        })

        expect(result).toEqual({ queued: true })
        expect(pool.get('taskList', 'list-1')).toBeUndefined()
        expect(pool.get('taskItem', 'item-1')).toBeUndefined()
      })
    })
  })
})
