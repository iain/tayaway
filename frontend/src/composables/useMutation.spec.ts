import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  makeEvent,
  makeTaskItem,
  makeTaskList,
  okResponse,
} from '@/test/factories'
import { showingChange } from '@/test/fakeQueue'
import type { ApiResponse } from '@/api/client'
import { useMutation, type CommandEnqueuer } from './useMutation'
import { useObjectPoolStore } from '@/stores/objectPool'
import { createRef } from '@/stores/optimisticChanges'
import { useWorkspaceStore } from '@/stores/workspace'
import { ChangeNotStoredError, CommandQueuedError } from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import { queueClosed } from '@/api/storageClosed'

// Mock commandQueue — useMutation only needs the enqueue facade it hands
// to fn(); linkage tests assert on the optimistic ref threaded into it.
const enqueueMock = vi.hoisted(() => vi.fn())

// Sends a command that is answered like this
function sending<T>(answer: () => Promise<ApiResponse<T>>) {
  return (queue: CommandEnqueuer) => {
    enqueueMock.mockImplementationOnce((...args: unknown[]) =>
      showingChange(args, answer)
    )
    return queue.enqueue<T>('POST', '/x')
  }
}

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

  describe('[SYNC-G-105] when the device cannot store the change', () => {
    const notStored = async () => {
      throw new ChangeNotStoredError(new Error('Disk full'))
    }

    it('says so, wherever the change was made', async () => {
      await expect(useMutation().mutate('fail', notStored)).rejects.toThrow(
        ChangeNotStoredError
      )

      expect(useNotificationsStore().notifications).toMatchObject([
        {
          type: 'error',
          message:
            "This device couldn't store your change, so it wasn't saved. Its storage may be full.",
        },
      ])
    })

    it('leaves that to the dialog of a closed queue', async () => {
      queueClosed.value = true

      await expect(useMutation().mutate('fail', notStored)).rejects.toThrow()

      expect(useNotificationsStore().notifications).toEqual([])
      queueClosed.value = false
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
    it('shows the object while it is sent, and returns the answer', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()

      const result = await create(
        'fail',
        makeEvent({ id: 'temp-1', name: 'New Event' }),
        sending(async () => {
          expect(pool.get('event', 'temp-1')?.name).toBe('New Event')
          return okResponse({ id: 'real-1' })
        })
      )

      expect(result).toEqual({ queued: false, data: { id: 'real-1' } })
      // Until the server's copy replaces it
      expect(pool.get('event', 'temp-1')?.name).toBe('New Event')
    })

    it('[SYNC-G-315] shows a created object in the scopes it is given', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()
      const scopes = [Scope.personal(), Scope.workspace('ws-new')]

      await create(
        'fail',
        makeEvent({ id: 'temp-1' }),
        sending(async () => okResponse(null)),
        { scopes }
      )

      expect(pool.scopesOf('temp-1')).toEqual(scopes)
      expect(pool.isTemp('temp-1')).toBe(true)
    })

    it('[SYNC-G-402] keeps a created object through a sync that lacks it', async () => {
      const pool = useObjectPoolStore()
      const { create } = useMutation()

      const result = await create(
        'fail',
        makeEvent({ id: 'temp-1', name: 'Queued Event' }),
        sending(async () => {
          throw new CommandQueuedError()
        })
      )
      pool.replaceScope(Scope.workspace('ws-1'), [makeEvent({ id: 'other-1' })])

      expect(result).toEqual({ queued: true })
      expect(pool.get('event', 'temp-1')?.name).toBe('Queued Event')
    })

    it('shows several objects of one command, and takes them all back when refused', async () => {
      const pool = useObjectPoolStore()
      const { create, error } = useMutation()

      const creating = create(
        'fail',
        [makeEvent({ id: 'temp-1' }), makeEvent({ id: 'temp-2' })],
        sending(async () => {
          expect(pool.getAll('event')).toHaveLength(2)
          throw new Error('Server error')
        })
      )

      await expect(creating).rejects.toThrow('Server error')
      expect(pool.getAll('event')).toHaveLength(0)
      expect(error.value).toBe('fail')
    })
  })

  describe('update', () => {
    function rename(answer: () => Promise<ApiResponse<unknown>>) {
      useObjectPoolStore().importObjects([makeEvent({ name: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      return useMutation().update(
        'fail',
        'event',
        'evt-1',
        { name: 'Updated' },
        sending(answer)
      )
    }

    it('shows the new values while they are sent, and returns the answer', async () => {
      const pool = useObjectPoolStore()

      const result = await rename(async () => {
        expect(pool.get('event', 'evt-1')?.name).toBe('Updated')
        return okResponse(null)
      })

      expect(result).toEqual({ queued: false, data: null })
    })

    // The server's copy is in by then. Kept longer, the overlay would hide
    // what others change next.
    it('ends the overlay on success, even when the client clock is ahead of the server', async () => {
      const pool = useObjectPoolStore()

      await rename(async () => {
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
      })

      expect(pool.hasPending('event', 'evt-1')).toBe(false)
      expect(pool.get('event', 'evt-1')?.name).toBe('Updated')
    })

    it('keeps the overlay while the change waits', async () => {
      const pool = useObjectPoolStore()

      await rename(async () => {
        throw new CommandQueuedError()
      })

      expect(pool.get('event', 'evt-1')?.name).toBe('Updated')
      expect(pool.hasPending('event', 'evt-1')).toBe(true)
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
        undefined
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
        undefined
      )
    })

    it('[SYNC-G-101] stores what an update created and where with the command, so the queue can show it again', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      useObjectPoolStore().importObjects([makeEvent()])
      const { update } = useMutation()
      const next = makeEvent({ id: 'temp-1', workspaceId: 'ws-2' })

      await update(
        'fail',
        'event',
        'evt-1',
        { name: 'Done' },
        (q) => q.enqueue('PATCH', '/api/events/evt-1', { name: 'Done' }),
        { also: [createRef(next, [Scope.workspace('ws-2')])] }
      )

      const refs = enqueueMock.mock.calls[0]![3]
      expect(refs).toEqual([
        expect.objectContaining({ kind: 'update', objectId: 'evt-1' }),
        {
          kind: 'create',
          objectType: 'event',
          objectId: 'temp-1',
          object: next,
          scopes: [Scope.workspace('ws-2')],
        },
      ])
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
        undefined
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

    it('[SYNC-G-408] records the values the user saw when those are no longer the current ones', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())
      const opened = makeEvent({ name: 'Original' })
      useObjectPoolStore().importObjects([makeEvent({ name: 'Newer' })], {
        scope: Scope.workspace('test'),
      })

      await useMutation().update(
        'fail',
        'event',
        'evt-1',
        { name: 'Renamed' },
        (q) => q.enqueue('PUT', '/api/events/evt-1', { name: 'Renamed' }),
        { seen: opened }
      )

      expect(enqueueMock.mock.calls[0]![3]).toMatchObject({
        base: { name: 'Original' },
        replaced: { name: 'Newer' },
      })
    })

    it('[SYNC-G-408] records a field its user saw empty as having no value', async () => {
      enqueueMock.mockRejectedValueOnce(new CommandQueuedError())

      await useMutation().update(
        'fail',
        'event',
        'evt-1',
        { description: 'Bring a towel' },
        (q) => q.enqueue('PUT', '/api/events/evt-1', {}),
        { seen: { description: '' } }
      )

      expect(enqueueMock.mock.calls[0]![3]).toMatchObject({
        base: { description: null },
      })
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
    function deleteList(answer: () => Promise<ApiResponse<unknown>>) {
      useObjectPoolStore().importObjects(
        [
          makeTaskList({ id: 'list-1' }),
          makeTaskList({ id: 'list-2' }),
          makeTaskItem({ id: 'item-1', taskListId: 'list-1' }),
          makeTaskItem({ id: 'item-2', taskListId: 'list-2' }),
        ],
        { scope: Scope.workspace('test') }
      )
      return useMutation().destroy(
        'fail',
        'taskList',
        'list-1',
        sending(answer)
      )
    }

    function shownIds(): string[] {
      const pool = useObjectPoolStore()
      return [...pool.getAll('taskList'), ...pool.getAll('taskItem')]
        .map((object) => object.id)
        .sort()
    }

    it('[SYNC-G-202] hides the object and its children while the delete is sent', async () => {
      const result = await deleteList(async () => {
        expect(shownIds()).toEqual(['item-2', 'list-2'])
        return okResponse(null)
      })

      expect(result).toEqual({ queued: false, data: null })
      expect(shownIds()).toEqual(['item-2', 'list-2'])
    })

    it('keeps them hidden while the delete waits', async () => {
      const result = await deleteList(async () => {
        throw new CommandQueuedError()
      })

      expect(result).toEqual({ queued: true })
      expect(shownIds()).toEqual(['item-2', 'list-2'])
    })

    it('shows them again when the server refuses', async () => {
      await expect(
        deleteList(async () => {
          throw new Error('Server error')
        })
      ).rejects.toThrow('Server error')

      expect(shownIds()).toEqual(['item-1', 'item-2', 'list-1', 'list-2'])
    })
  })
})
