import { useMutation } from '@/composables/useMutation'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import type { Rejection } from '@/api/commandDb'
import type { ObjectType } from '@/types/pool'

/**
 * Sends a change the server turned down again. An update goes as the same
 * change it was: shown at once, and tied to its object, so a second
 * rejection is shown where the first was. A rejection from before changes
 * were kept goes as the request it was.
 */
export function useRetryRejection() {
  const { update } = useMutation()

  async function retry(rejection: Rejection): Promise<void> {
    const queue = useCommandQueueStore()
    try {
      if (rejection.changes && rejection.objectType && rejection.objectId) {
        await queue.acknowledgeRejection(rejection.id)
        await update(
          'Couldn’t save',
          rejection.objectType as ObjectType,
          rejection.objectId,
          rejection.changes,
          (commandQueue) =>
            commandQueue.enqueue(
              rejection.method,
              rejection.path,
              plainCopy(rejection.body)
            )
        )
      } else {
        await queue.retryRejection(rejection.id)
      }
    } catch {
      // Turned down again: the queue keeps the new rejection, which says why
    }
  }

  return { retry }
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
  const base = rejection.base
  return Object.keys(base).some(
    (field) => !sameValue(current?.[field] ?? null, base[field] ?? null)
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
