import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { okResponse } from '@/test/factories'
import { useTaskItemsStore } from './taskItems'
import { useObjectPoolStore } from './objectPool'
import { useWorkspaceStore } from './workspace'
import { CommandQueuedError } from '@/stores/commandQueue'
import type { ObjectTypeMap, PoolTaskItem, RecurrenceRule } from '@/types/pool'
import type { OptimisticRef } from '@/api/commandDb'
import { showingChange } from '@/test/fakeQueue'
import type { ApiResponse } from '@/api/client'

function makeTaskItem(
  overrides: Partial<ObjectTypeMap['taskItem']> = {}
): ObjectTypeMap['taskItem'] {
  return {
    id: 'item-1',
    objectType: 'taskItem',
    taskListId: 'list-1',
    userId: 'user-1',
    content: 'Buy groceries',
    completedAt: null,
    position: 1000,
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

let enqueueImpl: () => Promise<ApiResponse<unknown>> = async () =>
  okResponse({ objects: [] })

const enqueueMock = vi.fn((...args: unknown[]) =>
  showingChange(args, enqueueImpl)
)

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      enqueue: enqueueMock,
    }),
  }
})

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ currentUserId: 'user-1' }),
}))

describe('taskItems store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // Optimistic temp task items are scope-less; useMutation tags them with
    // the active workspace's scope and throws if none is set.
    localStorage.setItem('current_workspace_id', 'test')
    useWorkspaceStore().initialize(['test'])
    enqueueImpl = async () => okResponse({ objects: [] })
  })

  describe('addItem', () => {
    it('adds an item assigned to someone', async () => {
      const pool = useObjectPoolStore()
      const store = useTaskItemsStore()

      let assigneeDuringCall: unknown
      enqueueImpl = async () => {
        assigneeDuringCall = pool.getAll('taskItem')[0]?.assigneeUserId
        return okResponse({ objects: [] })
      }

      const { itemId } = await store.addItem('list-1', 'Tent', {
        assigneeUserId: 'user-1',
      })

      expect(assigneeDuringCall).toBe('user-1')
      expect(enqueueMock.mock.lastCall![2]).toEqual({
        content: 'Tent',
        id: itemId,
        assignee_user_id: 'user-1',
      })
    })

    it('inserts a temp task item into the pool optimistically', async () => {
      const pool = useObjectPoolStore()
      const store = useTaskItemsStore()

      let itemDuringCall: ObjectTypeMap['taskItem'] | undefined
      enqueueImpl = async () => {
        itemDuringCall = pool.getAll('taskItem')[0]
        return okResponse({ objects: [] })
      }

      const { itemId } = await store.addItem('list-1', 'Pack bags')

      expect(itemDuringCall).toBeDefined()
      expect(itemDuringCall!.content).toBe('Pack bags')
      expect(itemDuringCall!.taskListId).toBe('list-1')
      expect(itemDuringCall!.id).toBe(itemId)
      expect(itemDuringCall!.completedAt).toBeNull()
    })

    it('keeps the temp item when request is queued offline', async () => {
      const pool = useObjectPoolStore()
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      const { itemId, queued } = await store.addItem('list-1', 'Pack bags')

      expect(queued).toBe(true)
      expect(pool.get('taskItem', itemId)).toBeDefined()
    })

    it('removes the temp item on server error', async () => {
      const pool = useObjectPoolStore()
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(store.addItem('list-1', 'Pack bags')).rejects.toThrow(
        'Server error'
      )

      expect(pool.getAll('taskItem')).toHaveLength(0)
      expect(store.error).toBe('Failed to add item')
    })
  })

  describe('updateItem', () => {
    it('optimistically updates content', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ content: 'Old content' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      let contentDuringCall: string | undefined
      enqueueImpl = async () => {
        contentDuringCall = pool.get('taskItem', 'item-1')?.content
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', { content: 'New content' })

      expect(contentDuringCall).toBe('New content')
    })

    it('sets completedAt to a timestamp when completing', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ completedAt: null })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      let completedAtDuringCall: string | null | undefined
      enqueueImpl = async () => {
        completedAtDuringCall = pool.get('taskItem', 'item-1')?.completedAt
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', { completed: true })

      expect(completedAtDuringCall).not.toBeNull()
      expect(typeof completedAtDuringCall).toBe('string')
    })

    it('sets completedAt to null when uncompleting', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [makeTaskItem({ completedAt: '2026-01-05T10:00:00.000Z' })],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      let completedAtDuringCall: string | null | undefined
      enqueueImpl = async () => {
        completedAtDuringCall = pool.get('taskItem', 'item-1')?.completedAt
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', { completed: false })

      expect(completedAtDuringCall).toBeNull()
    })

    it('sets a due date, shown at once and sent as JSCalendar fields', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      let duringCall: unknown
      enqueueImpl = async () => {
        const item = pool.get('taskItem', 'item-1')
        duringCall = [item?.due, item?.showWithoutTime]
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', {
        due: '2027-01-15T00:00:00',
        showWithoutTime: true,
      })

      expect(duringCall).toEqual(['2027-01-15T00:00:00', true])
      const [method, path, body] = enqueueMock.mock.lastCall!
      expect([method, path, body]).toEqual([
        'PUT',
        '/task-lists/list-1/items/item-1',
        { due: '2027-01-15T00:00:00', show_without_time: true },
      ])
    })

    it('assigns a task, shown at once', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      let duringCall: unknown
      enqueueImpl = async () => {
        duringCall = pool.get('taskItem', 'item-1')?.assigneeUserId
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', { assigneeUserId: 'user-2' })

      expect(duringCall).toBe('user-2')
      const [method, path, body] = enqueueMock.mock.lastCall!
      expect([method, path, body]).toEqual([
        'PUT',
        '/task-lists/list-1/items/item-1',
        { assignee_user_id: 'user-2' },
      ])
    })

    it('unassigns a task', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ assigneeUserId: 'user-2' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      await store.updateItem('list-1', 'item-1', { assigneeUserId: null })

      expect(enqueueMock.mock.lastCall![2]).toEqual({ assignee_user_id: null })
    })

    it('shows you as the one who completed it, and no one once undone', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      let duringCall: unknown
      enqueueImpl = async () => {
        duringCall = pool.get('taskItem', 'item-1')?.completedByUserId
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', { completed: true })
      expect(duringCall).toBe('user-1')

      await store.updateItem('list-1', 'item-1', { completed: false })
      expect(duringCall).toBeNull()
    })

    it('writes a note, shown at once and sent as JSCalendar’s description', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      let duringCall: unknown
      enqueueImpl = async () => {
        duringCall = pool.get('taskItem', 'item-1')?.description
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', {
        description: 'Oat, not soy',
      })

      expect(duringCall).toBe('Oat, not soy')
      expect(enqueueMock.mock.lastCall![2]).toEqual({
        description: 'Oat, not soy',
      })
    })

    it('removes a blank note', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ description: 'Old' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()
      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.updateItem('list-1', 'item-1', { description: '  ' })

      expect(pool.get('taskItem', 'item-1')?.description).toBeNull()
      expect(enqueueMock.mock.lastCall![2]).toEqual({ description: null })
    })

    it('rolls back update on server error', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ content: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(
        store.updateItem('list-1', 'item-1', { content: 'Changed' })
      ).rejects.toThrow()

      expect(pool.get('taskItem', 'item-1')?.content).toBe('Original')
      expect(pool.hasPending('taskItem', 'item-1')).toBe(false)
    })

    it('keeps pending update when queued offline', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ content: 'Original' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.updateItem('list-1', 'item-1', { content: 'Changed' })

      expect(pool.get('taskItem', 'item-1')?.content).toBe('Changed')
      expect(pool.hasPending('taskItem', 'item-1')).toBe(true)
    })
  })

  describe('repeating tasks', () => {
    const DAILY: RecurrenceRule = {
      '@type': 'RecurrenceRule',
      frequency: 'daily',
    }

    function repeating() {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({
            due: '2027-01-15T09:00:00',
            recurrenceRules: [DAILY],
            repeatFrom: 'due',
            assigneeUserId: 'user-2',
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      return pool
    }

    function sentBody(): Record<string, unknown> {
      return enqueueMock.mock.lastCall![2] as Record<string, unknown>
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2027-01-15T12:00:00Z'))
      enqueueMock.mockClear()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('sets a repeat, shown at once and sent as JSCalendar fields', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ due: '2027-01-15T09:00:00' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      await store.updateItem('list-1', 'item-1', {
        recurrenceRules: [DAILY],
        repeatFrom: 'completion',
      })

      expect(sentBody()).toEqual({
        recurrence_rules: [DAILY],
        repeat_from: 'completion',
      })
    })

    it('brings it back once done, shown at once', async () => {
      const pool = repeating()
      const store = useTaskItemsStore()

      let duringCall: PoolTaskItem[] = []
      enqueueImpl = async () => {
        duringCall = pool.getAll('taskItem').map((item) => ({ ...item }))
        return okResponse({ objects: [] })
      }

      await store.updateItem('list-1', 'item-1', { completed: true })

      const nextId = sentBody().next_id
      expect(nextId).toEqual(expect.any(String))
      const done = duringCall.find((item) => item.id === 'item-1')!
      const next = duringCall.find((item) => item.id === nextId)!
      expect(done.completedAt).not.toBeNull()
      expect(done.recurrenceRules).toBeNull()
      expect(next).toMatchObject({
        taskListId: 'list-1',
        content: 'Buy groceries',
        completedAt: null,
        due: '2027-01-16T09:00:00',
        assigneeUserId: 'user-2',
        recurrenceRules: [DAILY],
        repeatFrom: 'due',
      })
    })

    it('stores the next one with the command, to show it again offline', async () => {
      repeating()
      const store = useTaskItemsStore()
      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.updateItem('list-1', 'item-1', { completed: true })

      const refs = enqueueMock.mock.lastCall![3] as OptimisticRef[]
      expect(refs.map((ref) => ref.kind)).toEqual(['update', 'create'])
      expect(refs[1]).toMatchObject({ objectId: sentBody().next_id })
      expect(useObjectPoolStore().getAll('taskItem')).toHaveLength(2)
    })

    it('doesn’t count the rule it clears as seen, so no partner is told it was replaced', async () => {
      repeating()
      const store = useTaskItemsStore()

      await store.updateItem('list-1', 'item-1', { completed: true })

      const refs = enqueueMock.mock.lastCall![3] as OptimisticRef[]
      const update = refs[0] as Extract<OptimisticRef, { kind: 'update' }>
      expect(Object.keys(update.base ?? {})).not.toContain('recurrenceRules')
      expect(Object.keys(update.base ?? {})).not.toContain('repeatFrom')
      expect(update.overlay?.changes).toMatchObject({ recurrenceRules: null })
    })

    it('puts the next one just after it, as the server does', async () => {
      const pool = repeating()
      pool.importObjects(
        [
          makeTaskItem({ id: 'item-2', position: 1004 }),
          makeTaskItem({ id: 'item-3', position: 1010 }),
          makeTaskItem({
            id: 'other-list',
            taskListId: 'list-2',
            position: 1001,
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      await store.updateItem('list-1', 'item-1', { completed: true })

      const nextId = sentBody().next_id as string
      expect(pool.get('taskItem', nextId)?.position).toBe(1002)
    })

    it('completes a task whose due date went while its repeat waits to be sent', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({
            due: null,
            recurrenceRules: [DAILY],
            repeatFrom: 'due',
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      await store.updateItem('list-1', 'item-1', { completed: true })

      expect(sentBody()).toEqual({ completed: true })
    })

    it('takes the next one away again when refused', async () => {
      const pool = repeating()
      const store = useTaskItemsStore()
      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(
        store.updateItem('list-1', 'item-1', { completed: true })
      ).rejects.toThrow()

      expect(pool.getAll('taskItem')).toHaveLength(1)
      expect(pool.get('taskItem', 'item-1')?.recurrenceRules).toEqual([DAILY])
    })

    it('drops the repeat with the due date', async () => {
      const pool = repeating()
      const store = useTaskItemsStore()
      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.updateItem('list-1', 'item-1', { due: null })

      expect(pool.get('taskItem', 'item-1')).toMatchObject({
        recurrenceRules: null,
        repeatFrom: null,
      })
    })
  })

  describe('repositionItem', () => {
    it('optimistically updates the position', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ position: 1000 })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      let positionDuringCall: number | undefined
      enqueueImpl = async () => {
        positionDuringCall = pool.get('taskItem', 'item-1')?.position
        return okResponse({ objects: [] })
      }

      // Place between positions 500 and 1000
      await store.repositionItem('list-1', 'item-1', 500, 1000)

      // New position should be between 500 and 1000
      expect(positionDuringCall).toBeGreaterThan(500)
      expect(positionDuringCall).toBeLessThan(1000)
    })

    it('updates taskListId when moving across lists', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ taskListId: 'list-1' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      let listDuringCall: string | undefined
      enqueueImpl = async () => {
        listDuringCall = pool.get('taskItem', 'item-1')?.taskListId
        return okResponse({ objects: [] })
      }

      await store.repositionItem('list-1', 'item-1', null, null, 'list-2')

      expect(listDuringCall).toBe('list-2')
    })

    it("[SYNC-G-404] [SYNC-G-501] sends a move by the item's ID, with its new list and a position value together, never an index", async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ taskListId: 'list-1' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()
      enqueueMock.mockClear()

      await store.repositionItem('list-1', 'item-1', 500, 1000, 'list-2')

      const [method, path, body] = enqueueMock.mock.calls[0]!
      expect([method, path]).toEqual(['PUT', '/task-lists/list-1/items/item-1'])
      expect(body).toEqual({ position: 750, task_list_id: 'list-2' })
    })

    it('does not change taskListId when staying in same list', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem({ taskListId: 'list-1' })], {
        scope: Scope.workspace('test'),
      })
      const store = useTaskItemsStore()

      let listDuringCall: string | undefined
      enqueueImpl = async () => {
        listDuringCall = pool.get('taskItem', 'item-1')?.taskListId
        return okResponse({ objects: [] })
      }

      await store.repositionItem('list-1', 'item-1', null, null, 'list-1')

      expect(listDuringCall).toBe('list-1')
    })
  })

  describe('deleteItem', () => {
    it('optimistically removes the item from the pool', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      let presentDuringCall: boolean | undefined
      enqueueImpl = async () => {
        presentDuringCall = pool.get('taskItem', 'item-1') !== undefined
        return okResponse({ objects: [] })
      }

      await store.deleteItem('list-1', 'item-1')

      expect(presentDuringCall).toBe(false)
      expect(pool.get('taskItem', 'item-1')).toBeUndefined()
    })

    it('restores the item when the API call fails', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(store.deleteItem('list-1', 'item-1')).rejects.toThrow(
        'Server error'
      )

      expect(pool.get('taskItem', 'item-1')).toBeDefined()
      expect(store.error).toBe('Failed to delete item')
    })

    it('keeps the item removed when queued offline', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects([makeTaskItem()], { scope: Scope.workspace('test') })
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.deleteItem('list-1', 'item-1')

      expect(pool.get('taskItem', 'item-1')).toBeUndefined()
    })
  })

  describe('clearCompleted', () => {
    it('optimistically removes completed items from the pool', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({
            id: 'item-1',
            completedAt: '2026-01-05T10:00:00.000Z',
          }),
          makeTaskItem({
            id: 'item-2',
            completedAt: '2026-01-06T10:00:00.000Z',
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      let itemsDuringCall: ObjectTypeMap['taskItem'][] | undefined
      enqueueImpl = async () => {
        itemsDuringCall = pool.getAll('taskItem')
        return okResponse({ objects: [] })
      }

      await store.clearCompleted('list-1', ['item-1', 'item-2'])

      expect(itemsDuringCall).toHaveLength(0)
      expect(pool.getAll('taskItem')).toHaveLength(0)
    })

    it('leaves their reminders to the server, which moves those of a repeating task', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({ id: 'item-1' }),
          {
            id: 'alert-1',
            objectType: 'taskAlert',
            userId: 'user-1',
            workspaceId: 'ws-1',
            taskItemId: 'item-1',
            trigger: {
              '@type': 'OffsetTrigger',
              offset: '-PT15M',
              relativeTo: 'end',
            },
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        { scope: Scope.workspace('test') }
      )
      enqueueImpl = async () => okResponse({ objects: [] })

      await useTaskItemsStore().clearCompleted('list-1', ['item-1'])

      expect(pool.get('taskItem', 'item-1')).toBeUndefined()
      expect(pool.get('taskAlert', 'alert-1')).toBeDefined()
    })

    it('restores completed items on server error', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({
            id: 'item-1',
            completedAt: '2026-01-05T10:00:00.000Z',
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      await expect(store.clearCompleted('list-1', ['item-1'])).rejects.toThrow(
        'Server error'
      )

      expect(pool.get('taskItem', 'item-1')).toBeDefined()
      expect(store.error).toBe('Failed to clear completed items')
    })

    it('keeps completed items removed when queued offline', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({
            id: 'item-1',
            completedAt: '2026-01-05T10:00:00.000Z',
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new CommandQueuedError()
      }

      await store.clearCompleted('list-1', ['item-1'])

      expect(pool.get('taskItem', 'item-1')).toBeUndefined()
    })

    it('does not restore items that were already absent from the pool', async () => {
      const pool = useObjectPoolStore()
      // item-absent was never in the pool (maybe already removed by WS)
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new Error('Server error')
      }

      // Should not crash even when items are not in the pool
      await expect(
        store.clearCompleted('list-1', ['item-absent'])
      ).rejects.toThrow('Server error')

      expect(pool.getAll('taskItem')).toHaveLength(0)
    })
  })

  describe('$reset', () => {
    it('clears loading and error state', async () => {
      const store = useTaskItemsStore()

      enqueueImpl = async () => {
        throw new Error('fail')
      }
      try {
        await store.addItem('list-1', 'x')
      } catch {
        // expected
      }

      expect(store.error).toBe('Failed to add item')

      store.$reset()

      expect(store.loading).toBe(false)
      expect(store.error).toBeNull()
    })
  })

  describe('rollback linkage', () => {
    it('links clearCompleted to the removed items for restore', async () => {
      const pool = useObjectPoolStore()
      pool.importObjects(
        [
          makeTaskItem({
            id: 'item-1',
            completedAt: '2026-01-05T10:00:00.000Z',
          }),
        ],
        { scope: Scope.workspace('test') }
      )
      const store = useTaskItemsStore()

      await store.clearCompleted('list-1', ['item-1'])

      expect(enqueueMock).toHaveBeenCalledWith(
        'POST',
        '/task-lists/list-1/clear-completed',
        { ids: ['item-1'] },
        {
          kind: 'destroy',
          removed: [
            expect.objectContaining({
              object: expect.objectContaining({ id: 'item-1' }),
            }),
          ],
          cached: true,
        }
      )
    })
  })
})
