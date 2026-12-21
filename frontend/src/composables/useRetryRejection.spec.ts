import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useRetryRejection, isSuperseded } from './useRetryRejection'
import { useCommandQueueStore, CommandQueuedError } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { makeTaskItem, seedPool } from '@/test/factories'
import type { Rejection } from '@/api/commandDb'

function rejectedAssign(overrides: Partial<Rejection> = {}): Rejection {
  return {
    id: 'rejection-1',
    label: null,
    reason: 'No',
    method: 'PUT',
    path: '/task-lists/list-1/items/item-1',
    body: { assignee_user_id: 'u-2' },
    objectType: 'taskItem',
    objectId: 'item-1',
    rejectedAt: Date.now(),
    changes: { assigneeUserId: 'u-2' },
    base: { assigneeUserId: null },
    ...overrides,
  }
}

describe('useRetryRejection', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    seedPool(
      useObjectPoolStore(),
      makeTaskItem({ id: 'item-1', assigneeUserId: null })
    )
  })

  it('sends a rejected update again as the same change, shown at once and tied to its object', async () => {
    const queue = useCommandQueueStore()
    vi.spyOn(queue, 'acknowledgeRejection').mockResolvedValue()
    const enqueue = vi
      .spyOn(queue, 'enqueue')
      .mockRejectedValue(new CommandQueuedError())

    await useRetryRejection().retry(rejectedAssign())

    expect(queue.acknowledgeRejection).toHaveBeenCalledWith('rejection-1')
    expect(enqueue).toHaveBeenCalledWith(
      'PUT',
      '/task-lists/list-1/items/item-1',
      { assignee_user_id: 'u-2' },
      expect.objectContaining({
        kind: 'update',
        objectType: 'taskItem',
        objectId: 'item-1',
      }),
      expect.anything()
    )
    expect(useObjectPoolStore().get('taskItem', 'item-1')?.assigneeUserId).toBe(
      'u-2'
    )
  })

  it('settles quietly when the server turns it down again: the new rejection says why', async () => {
    const queue = useCommandQueueStore()
    vi.spyOn(queue, 'acknowledgeRejection').mockResolvedValue()
    vi.spyOn(queue, 'enqueue').mockRejectedValue(new Error('Still no'))

    await expect(
      useRetryRejection().retry(rejectedAssign())
    ).resolves.toBeUndefined()
    expect(useObjectPoolStore().get('taskItem', 'item-1')?.assigneeUserId).toBe(
      null
    )
  })

  it('sends an older rejection, without its change, as it was', async () => {
    const queue = useCommandQueueStore()
    const retryRejection = vi.spyOn(queue, 'retryRejection').mockResolvedValue()

    await useRetryRejection().retry(
      rejectedAssign({ changes: undefined, base: undefined })
    )

    expect(retryRejection).toHaveBeenCalledWith('rejection-1')
  })

  describe('isSuperseded', () => {
    it('is not, while the fields hold what they held before the change', () => {
      expect(isSuperseded(rejectedAssign())).toBe(false)
    })

    it('is, once a later change has set those fields', () => {
      useObjectPoolStore().addPending('taskItem', 'item-1', {
        assigneeUserId: 'u-3',
      })

      expect(isSuperseded(rejectedAssign())).toBe(true)
    })

    it('reads values alike whatever order their keys came in', () => {
      const rule = { frequency: 'weekly', interval: 2 }
      seedPool(
        useObjectPoolStore(),
        makeTaskItem({
          id: 'item-2',
          recurrenceRules: [{ interval: 2, frequency: 'weekly' }] as never,
        })
      )

      expect(
        isSuperseded(
          rejectedAssign({
            objectId: 'item-2',
            changes: { recurrenceRules: null },
            base: { recurrenceRules: [rule] },
          })
        )
      ).toBe(false)
    })

    it('is not, for a rejection from before what it changed from was kept', () => {
      useObjectPoolStore().addPending('taskItem', 'item-1', {
        assigneeUserId: 'u-3',
      })

      expect(isSuperseded(rejectedAssign({ base: undefined }))).toBe(false)
    })
  })
})
