import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { useMutation } from '@/composables/useMutation'
import { useObjectPoolStore } from './objectPool'
import { useCommandQueueStore, CommandQueuedError } from './commandQueue'
import { useAuthStore } from './auth'
import { positionBetween } from '@/utils/position'
import { DateTime } from 'luxon'
import { deviceTimezone } from '@/utils/timezone'
import { nextDue } from '@/components/tasks/taskRepeat'
import type {
  PoolApiResponse,
  PoolTaskItem,
  RecurrenceRule,
  RepeatFrom,
} from '@/types/pool'

export const useTaskItemsStore = defineStore('taskItems', () => {
  const { loading, error, create, update, destroy } = useMutation()

  async function addItem(
    taskListId: string,
    content: string,
    { assigneeUserId = null }: { assigneeUserId?: string | null } = {}
  ) {
    const itemId = crypto.randomUUID()
    const now = nowIso()
    const tempItem: PoolTaskItem = {
      id: itemId,
      objectType: 'taskItem',
      taskListId,
      userId: useAuthStore().currentUserId ?? null,
      content,
      completedAt: null,
      position: Date.now(), // temporary; server assigns real position
      due: null,
      showWithoutTime: false,
      assigneeUserId,
      completedByUserId: null,
      recurrenceRules: null,
      repeatFrom: null,
      description: null,
      createdAt: now,
      updatedAt: now,
    }

    const body: Record<string, unknown> = { content, id: itemId }
    if (assigneeUserId) {
      body.assignee_user_id = assigneeUserId
    }

    const result = await create(
      'Failed to add item',
      tempItem,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'POST',
          `/task-lists/${taskListId}/items`,
          body
        )
    )
    return { itemId, queued: result.queued }
  }

  async function updateItem(
    taskListId: string,
    itemId: string,
    changes: {
      content?: string
      completed?: boolean
      // A null due removes it; showWithoutTime travels with it
      due?: string | null
      showWithoutTime?: boolean
      // A null assignee unassigns it
      assigneeUserId?: string | null
      // A null rule stops the repeat; repeatFrom travels with it
      recurrenceRules?: RecurrenceRule[] | null
      repeatFrom?: RepeatFrom
      // The note; blank removes it
      description?: string | null
    }
  ) {
    const pool = useObjectPoolStore()
    const item = pool.get('taskItem', itemId)
    const poolChanges: Partial<PoolTaskItem> = {}
    const body: Record<string, unknown> = {}
    const creates: PoolTaskItem[] = []
    const unseen: (keyof PoolTaskItem)[] = []
    if (changes.content !== undefined) {
      poolChanges.content = changes.content
      body.content = changes.content
    }
    if (changes.completed === true) {
      poolChanges.completedAt = nowIso()
      poolChanges.completedByUserId = useAuthStore().currentUserId ?? null
      body.completed = true
      // A repeating task comes back as a new task; the done one keeps
      // no rule, so undoing it doesn't bring it back twice
      if (item?.recurrenceRules && item.due && !item.completedAt) {
        const next = nextOccurrence(item)
        creates.push(next)
        poolChanges.recurrenceRules = null
        poolChanges.repeatFrom = null
        unseen.push('recurrenceRules', 'repeatFrom')
        body.next_id = next.id
      }
    } else if (changes.completed === false) {
      poolChanges.completedAt = null
      poolChanges.completedByUserId = null
      body.completed = false
    }
    if (changes.description !== undefined) {
      let note: string | null = null
      if (changes.description?.trim()) {
        note = changes.description
      }
      poolChanges.description = note
      body.description = note
    }
    if (changes.assigneeUserId !== undefined) {
      poolChanges.assigneeUserId = changes.assigneeUserId
      body.assignee_user_id = changes.assigneeUserId
    }
    if (changes.due !== undefined) {
      const showWithoutTime = changes.due !== null && !!changes.showWithoutTime
      poolChanges.due = changes.due
      poolChanges.showWithoutTime = showWithoutTime
      body.due = changes.due
      body.show_without_time = showWithoutTime
      // The server drops the repeat with the due date
      if (changes.due === null) {
        poolChanges.recurrenceRules = null
        poolChanges.repeatFrom = null
      }
    }
    if (changes.recurrenceRules !== undefined) {
      poolChanges.recurrenceRules = changes.recurrenceRules
      body.recurrence_rules = changes.recurrenceRules
      if (changes.recurrenceRules === null) {
        poolChanges.repeatFrom = null
      } else {
        poolChanges.repeatFrom = changes.repeatFrom ?? 'due'
        body.repeat_from = poolChanges.repeatFrom
      }
    }

    await update(
      'Failed to update item',
      'taskItem',
      itemId,
      poolChanges,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'PUT',
          `/task-lists/${taskListId}/items/${itemId}`,
          body
        ),
      { creates, unseen }
    )
  }

  // Between the done task and the one after it in its list, as the server
  // places it, so the two never share a position once one is undone
  function positionAfter(item: PoolTaskItem): number {
    const following = useObjectPoolStore()
      .getAll('taskItem')
      .filter(
        (other) =>
          other.taskListId === item.taskListId && other.position > item.position
      )
      .map((other) => other.position)
    if (following.length > 0) {
      return (item.position + Math.min(...following)) / 2
    } else {
      return item.position + 1
    }
  }

  // The task a repeating one comes back as, worked out as the server will.
  // Its reminders move to it on the server.
  function nextOccurrence(item: PoolTaskItem): PoolTaskItem {
    const pool = useObjectPoolStore()
    const list = pool.get('taskList', item.taskListId)
    const workspace = list && pool.get('workspace', list.workspaceId)
    const timeZone = workspace?.timezone ?? deviceTimezone()
    const today = DateTime.now().setZone(timeZone).toISODate()!
    const now = nowIso()
    return {
      ...item,
      id: crypto.randomUUID(),
      position: positionAfter(item),
      completedAt: null,
      completedByUserId: null,
      due: nextDue({
        due: item.due!,
        rule: item.recurrenceRules![0]!,
        repeatFrom: item.repeatFrom ?? 'due',
        completedOn: today,
        today,
      }),
      createdAt: now,
      updatedAt: now,
    }
  }

  async function repositionItem(
    sourceListId: string,
    itemId: string,
    beforePosition: number | null,
    afterPosition: number | null,
    targetListId?: string
  ) {
    const newPosition = positionBetween(beforePosition, afterPosition)
    const poolChanges: Partial<PoolTaskItem> = { position: newPosition }
    if (targetListId && targetListId !== sourceListId) {
      poolChanges.taskListId = targetListId
    }

    await update(
      'Failed to reposition item',
      'taskItem',
      itemId,
      poolChanges,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'PUT',
          `/task-lists/${sourceListId}/items/${itemId}`,
          {
            position: newPosition,
            ...(targetListId && targetListId !== sourceListId
              ? { task_list_id: targetListId }
              : {}),
          }
        )
    )
  }

  async function deleteItem(taskListId: string, itemId: string) {
    await destroy('Failed to delete item', 'taskItem', itemId, (commandQueue) =>
      commandQueue.enqueue(
        'DELETE',
        `/task-lists/${taskListId}/items/${itemId}`
      )
    )
  }

  async function clearCompleted(
    taskListId: string,
    completedItemIds: string[]
  ) {
    const pool = useObjectPoolStore()
    // Snapshot each item with its scope set so a rollback restores it to
    // the same delivery channels.
    const saved = completedItemIds.flatMap((id) => {
      const item = pool.getServer('taskItem', id)
      return item ? [{ object: item, scopes: pool.scopesOf(id) }] : []
    })

    // Optimistic: remove completed items from pool (single reactivity trigger)
    pool.removeMany('taskItem', completedItemIds)

    loading.value = true
    error.value = null
    try {
      const commandQueue = useCommandQueueStore()
      await commandQueue.enqueue(
        'POST',
        `/task-lists/${taskListId}/clear-completed`,
        // Only what the user saw: not a partner's, hidden by a filter
        { ids: completedItemIds },
        { kind: 'destroy', removed: saved }
      )
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        // Request queued for later — keep items optimistically removed
        return
      }
      pool.restore(saved)
      error.value = 'Failed to clear completed items'
      throw e
    } finally {
      loading.value = false
    }
  }

  function $reset() {
    loading.value = false
    error.value = null
  }

  return {
    loading,
    error,
    addItem,
    updateItem,
    repositionItem,
    deleteItem,
    clearCompleted,
    $reset,
  }
})
