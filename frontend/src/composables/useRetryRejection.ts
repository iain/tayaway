import { useMutation } from '@/composables/useMutation'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useNotificationsStore } from '@/stores/notifications'
import { nowIso } from '@/utils/date'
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
    } catch {
      // Turned down again, the queue keeps the new rejection, which says
      // why. Not stored, this one stays.
      if (!stored) couldNotStore()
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
  if (!rejection.base || !rejection.objectType || !rejection.objectId) {
    return false
  }
  const current = useObjectPoolStore().get(
    rejection.objectType as ObjectType,
    rejection.objectId
  ) as Record<string, unknown> | undefined
  // Not on this device: nothing to tell
  if (!current) return false
  const base = rejection.base
  return Object.keys(base).some(
    (field) => !sameValue(current[field] ?? null, base[field] ?? null)
  )
}

// Out of the store's reactive state, which IndexedDB can't store
function plainCopy(value: unknown): unknown {
  if (value === undefined) {
    return undefined
  } else {
    return JSON.parse(JSON.stringify(value)) as unknown
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
}

// Objects with their keys in one order, at every level
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sorted)
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    return Object.fromEntries(
      entries.map(([key, inner]) => [key, sorted(inner)])
    )
  } else {
    return value
  }
}
