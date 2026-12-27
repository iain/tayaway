import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useRetryRejection, isSuperseded } from './useRetryRejection'
import {
  ChangeNotStoredError,
  CommandQueuedError,
  useCommandQueueStore,
} from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useNotificationsStore } from '@/stores/notifications'
import { makeTaskItem, seedPool } from '@/test/factories'
import { showingChange } from '@/test/fakeQueue'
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

  // Stores the command, then ends as the server or the network would
  function storedThen(outcome: Error) {
    return vi
      .spyOn(useCommandQueueStore(), 'enqueue')
      .mockImplementation((...args) =>
        showingChange(args, async () => {
          throw outcome
        })
      )
  }

  function stored(rejection: Rejection): Rejection {
    useCommandQueueStore().rejections = [rejection]
    return rejection
  }

  it('sends a rejected update again as the same change, shown at once and tied to its object', async () => {
    const queue = useCommandQueueStore()
    const acknowledge = vi
      .spyOn(queue, 'acknowledgeRejection')
      .mockResolvedValue()
    const enqueue = storedThen(new CommandQueuedError())

    await useRetryRejection().retry(stored(rejectedAssign()))

    expect(acknowledge).toHaveBeenCalledWith('rejection-1')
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

  it('sends it in the workspace it was made in', async () => {
    vi.spyOn(useCommandQueueStore(), 'acknowledgeRejection').mockResolvedValue()
    const enqueue = storedThen(new CommandQueuedError())

    await useRetryRejection().retry(
      stored(rejectedAssign({ workspaceId: 'ws-other' }))
    )

    expect(enqueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ workspaceId: 'ws-other' })
    )
  })

  it('stamps a time it changes with the time of the retry', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-05T10:00:00Z') })
    vi.spyOn(useCommandQueueStore(), 'acknowledgeRejection').mockResolvedValue()
    storedThen(new CommandQueuedError())

    await useRetryRejection().retry(
      stored(
        rejectedAssign({
          body: { completed: true },
          changes: { completedAt: '2027-01-01T08:00:00.000Z' },
          base: { completedAt: null },
        })
      )
    )

    expect(useObjectPoolStore().get('taskItem', 'item-1')?.completedAt).toBe(
      '2027-01-05T10:00:00.000Z'
    )
    vi.useRealTimers()
  })

  it('settles quietly when the server turns it down again: the new rejection says why', async () => {
    vi.spyOn(useCommandQueueStore(), 'acknowledgeRejection').mockResolvedValue()
    storedThen(new Error('Still no'))

    await expect(
      useRetryRejection().retry(stored(rejectedAssign()))
    ).resolves.toBeUndefined()
    expect(useObjectPoolStore().get('taskItem', 'item-1')?.assigneeUserId).toBe(
      null
    )
  })

  it('keeps the rejection, and says so, when this device can’t store the retry', async () => {
    const queue = useCommandQueueStore()
    const acknowledge = vi.spyOn(queue, 'acknowledgeRejection')
    vi.spyOn(queue, 'enqueue').mockRejectedValue(new Error('QuotaExceeded'))
    const showError = vi.spyOn(useNotificationsStore(), 'showError')

    await useRetryRejection().retry(stored(rejectedAssign()))

    expect(acknowledge).not.toHaveBeenCalled()
    expect(showError).toHaveBeenCalledWith(
      'Couldn’t try again: this device couldn’t save the change.'
    )
  })

  it('leaves it to the general message when the queue can’t store the retry', async () => {
    const queue = useCommandQueueStore()
    vi.spyOn(queue, 'enqueue').mockRejectedValue(
      new ChangeNotStoredError(new Error('Disk full'))
    )
    const showError = vi.spyOn(useNotificationsStore(), 'showError')

    await useRetryRejection().retry(stored(rejectedAssign()))

    expect(showError).toHaveBeenCalledTimes(1)
  })

  it('does nothing with a rejection put away meanwhile, in another tab', async () => {
    const enqueue = vi.spyOn(useCommandQueueStore(), 'enqueue')
    useCommandQueueStore().rejections = []

    await useRetryRejection().retry(rejectedAssign())

    expect(enqueue).not.toHaveBeenCalled()
  })

  it('sends an older rejection, without its change, as it was', async () => {
    const queue = useCommandQueueStore()
    const retryRejection = vi.spyOn(queue, 'retryRejection').mockResolvedValue()

    await useRetryRejection().retry(
      stored(rejectedAssign({ changes: undefined, base: undefined }))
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

    it('is not, for a change its user hadn’t seen when making theirs', () => {
      expect(
        isSuperseded(
          rejectedAssign({
            base: { assigneeUserId: 'u-1' },
            replaced: { assigneeUserId: null },
          })
        )
      ).toBe(false)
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

    it('is not, for an object this device doesn’t have', () => {
      expect(
        isSuperseded(
          rejectedAssign({
            objectId: 'item-elsewhere',
            base: { assigneeUserId: 'u-1' },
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
