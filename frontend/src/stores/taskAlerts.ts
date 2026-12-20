import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { Scope } from '@/api/scope'
import { useMutation } from '@/composables/useMutation'
import { useObjectPoolStore } from './objectPool'
import { useAuthStore } from './auth'
import type {
  OffsetTrigger,
  PoolApiResponse,
  PoolTaskAlert,
} from '@/types/pool'

// The user's own reminders on tasks ("Remind me"). They live in the personal
// scope: a partner never receives them.
export const useTaskAlertsStore = defineStore('taskAlerts', () => {
  const { create, update, destroy } = useMutation()

  function alertFor(taskItemId: string): PoolTaskAlert | undefined {
    const userId = useAuthStore().currentUserId
    return useObjectPoolStore()
      .getAll('taskAlert')
      .find(
        (alert) => alert.taskItemId === taskItemId && alert.userId === userId
      )
  }

  // A null offset removes the reminder
  async function setAlert(
    workspaceId: string,
    taskListId: string,
    taskItemId: string,
    offset: string | null
  ) {
    const existing = alertFor(taskItemId)
    const path = `/task-lists/${taskListId}/items/${taskItemId}/alert`

    if (offset === null) {
      if (existing) {
        await destroy(
          'Failed to remove reminder',
          'taskAlert',
          existing.id,
          (queue) => queue.enqueue('DELETE', path)
        )
      }
    } else if (existing) {
      if (existing.trigger.offset !== offset) {
        const trigger = offsetTrigger(offset)
        await update(
          'Failed to change reminder',
          'taskAlert',
          existing.id,
          { trigger },
          (queue) =>
            queue.enqueue<PoolApiResponse>('PUT', path, {
              id: existing.id,
              trigger,
            })
        )
      }
    } else {
      const now = nowIso()
      const alert: PoolTaskAlert = {
        id: crypto.randomUUID(),
        objectType: 'taskAlert',
        userId: useAuthStore().currentUserId ?? '',
        workspaceId,
        taskItemId,
        trigger: offsetTrigger(offset),
        createdAt: now,
        updatedAt: now,
      }
      await create(
        'Failed to set reminder',
        alert,
        (queue) =>
          queue.enqueue<PoolApiResponse>('PUT', path, {
            id: alert.id,
            trigger: alert.trigger,
          }),
        { scopes: [Scope.personal()] }
      )
    }
  }

  return { alertFor, setAlert }
})

function offsetTrigger(offset: string): OffsetTrigger {
  return { '@type': 'OffsetTrigger', offset, relativeTo: 'end' }
}
