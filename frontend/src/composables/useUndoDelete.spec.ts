import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useUndoDelete } from './useUndoDelete'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useNotificationsStore } from '@/stores/notifications'
import type { ObjectTypeMap } from '@/types/pool'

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

const holdMock = vi.fn()
const cancelHeldMock = vi.fn()
const releaseHeldMock = vi.fn()

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      hold: holdMock,
      cancelHeld: cancelHeldMock,
      releaseHeld: releaseHeldMock,
    }),
  }
})

describe('useUndoDelete', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    holdMock.mockReset().mockResolvedValue('cmd-1')
    cancelHeldMock.mockReset().mockResolvedValue(true)
    releaseHeldMock.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('removes the object from the pool', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })
    expect(pool.get('taskItem', 'item-1')).toBeDefined()

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(pool.get('taskItem', 'item-1')).toBeUndefined()
  })

  // Stored at once, so a reload within the undo window keeps the delete
  // the user already sees. The rollback linkage rides along so a rejected
  // delete restores the removed objects.
  it('[SYNC-G-101] queues the delete as soon as the object disappears', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(holdMock).toHaveBeenCalledWith(
      'DELETE',
      '/task-lists/list-1/items/item-1',
      60_000,
      undefined,
      {
        kind: 'destroy',
        removed: [
          expect.objectContaining({
            object: expect.objectContaining({ id: 'item-1' }),
          }),
        ],
      },
      { onStored: expect.any(Function) }
    )
  })

  // Shown before it was stored, closing the app in between would bring the
  // object back on the next launch
  it('[SYNC-G-101] removes the object only once the delete is stored', async () => {
    let store = () => {}
    holdMock.mockImplementation(
      (...args: unknown[]) =>
        new Promise<string>((resolve) => {
          const { onStored } = args[5] as { onStored: () => void }
          store = () => {
            onStored()
            resolve('cmd-1')
          }
        })
    )
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    const deleting = undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(pool.get('taskItem', 'item-1')).toBeDefined()

    store()
    await deleting
    expect(pool.get('taskItem', 'item-1')).toBeUndefined()
  })

  it('shows a toast with Undo action', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    const notifications = useNotificationsStore()
    expect(notifications.notifications).toHaveLength(1)
    expect(notifications.notifications[0]!.message).toBe('Task deleted')
    expect(notifications.notifications[0]!.actionLabel).toBe('Undo')
  })

  it('[SYNC-G-105] puts the object back when the delete cannot be stored', async () => {
    holdMock.mockRejectedValue(new Error('QuotaExceededError'))
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(pool.get('taskItem', 'item-1')).toBeDefined()
    const notifications = useNotificationsStore()
    expect(
      notifications.notifications.find((n) => n.type === 'error')?.message
    ).toBe("Couldn't delete: this device couldn't save the change.")
  })

  it('queues nothing for an object that is already gone', async () => {
    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(holdMock).not.toHaveBeenCalled()
    expect(useNotificationsStore().notifications).toEqual([])
  })

  it('[SYNC-G-105] puts the object back when the delete fails after it was stored', async () => {
    holdMock.mockImplementation(async (...args: unknown[]) => {
      ;(args[5] as { onStored: () => void }).onStored()
      throw new Error('QuotaExceededError')
    })
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(pool.get('taskItem', 'item-1')!.content).toBe('Buy groceries')
  })

  // Nothing was removed, so nothing is put back over what arrived meanwhile
  it('leaves a newer copy alone when the delete could not be stored', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })
    holdMock.mockImplementation(async () => {
      pool.set(
        makeTaskItem({
          content: 'Buy oat milk',
          updatedAt: '2026-01-02T00:00:00.000Z',
        }),
        { scope: Scope.workspace('test') }
      )
      throw new Error('QuotaExceededError')
    })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(pool.get('taskItem', 'item-1')!.content).toBe('Buy oat milk')
  })

  async function deleteTask() {
    useObjectPoolStore().set(makeTaskItem(), { scope: Scope.workspace('test') })
    await useUndoDelete().undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })
    return useNotificationsStore()
  }

  it('[SYNC-G-101] offers Undo for 10 seconds, then sends the delete', async () => {
    const notifications = await deleteTask()

    await vi.advanceTimersByTimeAsync(9_999)
    expect(notifications.notifications).toHaveLength(1)
    expect(releaseHeldMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(notifications.notifications).toHaveLength(0)
    expect(releaseHeldMock).toHaveBeenCalledWith('cmd-1')
  })

  it('[SYNC-G-101] holds the delete back while the Undo is paused', async () => {
    const notifications = await deleteTask()
    const id = notifications.notifications[0]!.id

    notifications.pause(id)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(releaseHeldMock).not.toHaveBeenCalled()
  })

  it('sends nothing once undone, though the toast then goes', async () => {
    const notifications = await deleteTask()
    const toast = notifications.notifications[0]!

    void toast.action!()
    notifications.dismiss(toast.id)
    await vi.advanceTimersByTimeAsync(0)

    expect(releaseHeldMock).not.toHaveBeenCalled()
  })

  it('restores the object when Undo is clicked', async () => {
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })

    expect(pool.get('taskItem', 'item-1')).toBeUndefined()

    const notifications = useNotificationsStore()
    void notifications.notifications[0]!.action!()
    await vi.advanceTimersByTimeAsync(0)

    expect(cancelHeldMock).toHaveBeenCalledWith('cmd-1')
    expect(pool.get('taskItem', 'item-1')!.content).toBe('Buy groceries')
  })

  it('takes the user back to what came back, and only when it came back', async () => {
    const pool = useObjectPoolStore()
    const notifications = useNotificationsStore()
    const onUndone = vi.fn()
    async function deleteAndUndo(): Promise<void> {
      pool.set(makeTaskItem(), { scope: Scope.workspace('test') })
      await useUndoDelete().undoableDelete({
        objectType: 'taskItem',
        objectId: 'item-1',
        message: 'Task deleted',
        apiPath: '/task-lists/list-1/items/item-1',
        onUndone,
      })
      void notifications.notifications.at(-1)!.action!()
      await vi.advanceTimersByTimeAsync(0)
    }

    await deleteAndUndo()
    expect(onUndone).toHaveBeenCalledTimes(1)

    cancelHeldMock.mockResolvedValue(false)
    await deleteAndUndo()
    expect(onUndone).toHaveBeenCalledTimes(1)
  })

  it('says so when Undo comes too late to stop the delete', async () => {
    cancelHeldMock.mockResolvedValue(false)
    const pool = useObjectPoolStore()
    pool.set(makeTaskItem(), { scope: Scope.workspace('test') })

    const { undoableDelete } = useUndoDelete()
    await undoableDelete({
      objectType: 'taskItem',
      objectId: 'item-1',
      message: 'Task deleted',
      apiPath: '/task-lists/list-1/items/item-1',
    })
    const notifications = useNotificationsStore()
    void notifications.notifications[0]!.action!()
    await vi.advanceTimersByTimeAsync(0)

    expect(pool.get('taskItem', 'item-1')).toBeUndefined()
    expect(
      notifications.notifications.find((n) => n.type === 'error')?.message
    ).toBe("Couldn't undo: the delete was already sent.")
  })
})
