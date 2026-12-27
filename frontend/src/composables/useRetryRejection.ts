import { useMutation } from '@/composables/useMutation'
import {
  ChangeNotStoredError,
  useCommandQueueStore,
} from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useNotificationsStore } from '@/stores/notifications'
import { nowIso } from '@/utils/date'
import { plainCopy } from '@/utils/plainCopy'
import { sameJson } from '@/utils/sameJson'
import type { Rejection } from '@/api/commandDb'
import type { ObjectType } from '@/types/pool'

/**
 * Sends a change the server turned down again. A single update goes as the
 * same change it was: shown at once, and tied to its object, so a second
 * rejection is shown where the first was. Anything else goes as the
 * request it was. The rejection is put away once the retry is stored.
 */
export function useRetryRejection() {
  const { update } = useMutation()

  async function retry(rejection: Rejection): Promise<void> {
    const queue = useCommandQueueStore()
    // Put away meanwhile, in another tab
    if (!queue.rejections.some((r) => r.id === rejection.id)) return
    if (rejection.changes && rejection.objectType && rejection.objectId) {
      await retryUpdate(rejection, rejection.changes)
    } else {
      await retryRequest(rejection)
    }
  }

  async function retryUpdate(
    rejection: Rejection,
    changes: Record<string, unknown>
  ): Promise<void> {
    const queue = useCommandQueueStore()
    let stored = false
    try {
      await update(
        'Couldn’t save',
        rejection.objectType as ObjectType,
        rejection.objectId!,
        stampedNow(changes),
        (commandQueue) =>
          commandQueue.enqueue(
            rejection.method,
            rejection.path,
            plainCopy(rejection.body),
            undefined,
            {
              workspaceId: rejection.workspaceId,
              onStored: () => {
                stored = true
                void queue.acknowledgeRejection(rejection.id)
              },
            }
          )
      )
    } catch (error) {
      // Turned down again, the queue keeps the new rejection, which says
      // why. Not stored, this one stays, and useMutation has said so.
      const said = error instanceof ChangeNotStoredError
      if (!stored && !said) couldNotStore()
    }
  }

  async function retryRequest(rejection: Rejection): Promise<void> {
    const queue = useCommandQueueStore()
    try {
      await queue.retryRejection(rejection.id)
    } catch {
      // The queue puts it away once the retry is stored
      if (queue.rejections.some((r) => r.id === rejection.id)) couldNotStore()
    }
  }

  function couldNotStore(): void {
    useNotificationsStore().showError(
      'Couldn’t try again: this device couldn’t save the change.'
    )
  }

  return { retry }
}

// A time the change set is when it's made again: a task ticked now
function stampedNow(changes: Record<string, unknown>): Record<string, unknown> {
  const stamped: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(changes)) {
    if (field.endsWith('At') && typeof value === 'string') {
      stamped[field] = nowIso()
    } else {
      stamped[field] = value
    }
  }
  return stamped
}

/**
 * Whether a change was made since the rejected one, to the fields it
 * changed: then sending it again would undo that later change.
 */
export function isSuperseded(rejection: Rejection): boolean {
  // Older rejections only say what the user saw
  const before = rejection.replaced ?? rejection.base
  if (!before || !rejection.objectType || !rejection.objectId) {
    return false
  }
  const current = useObjectPoolStore().get(
    rejection.objectType as ObjectType,
    rejection.objectId
  ) as Record<string, unknown> | undefined
  // Not on this device: nothing to tell
  if (!current) return false
  return Object.keys(before).some(
    (field) => !sameJson(current[field], before[field])
  )
}
