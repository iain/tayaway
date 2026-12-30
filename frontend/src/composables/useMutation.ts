import { ref } from 'vue'
import { queueClosed } from '@/api/storageClosed'
import {
  ChangeNotStoredError,
  CommandQueuedError,
  useCommandQueueStore,
} from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import { useObjectPoolStore } from '@/stores/objectPool'
import type { OptimisticRef } from '@/api/commandDb'
import type { ApiResponse } from '@/api/client'
import type { ObjectType, ObjectTypeMap } from '@/types/pool'
import { plainCopy } from '@/utils/plainCopy'
import type { Scope } from '@/api/scope'
import { createRef, destroyRef, overlayRef } from '@/stores/optimisticChanges'

/**
 * The slice of the command queue handed to mutation callbacks. create/
 * update/destroy wrap the real store so enqueue carries the rollback
 * linkage — persisting it atomically with the command row closes the
 * window where a raced replay could permanently fail before a separately
 * registered linkage landed, stranding the optimistic state forever.
 */
export interface CommandEnqueuer {
  enqueue<T>(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    // What the change does to the screen, for `mutate` callers; create,
    // update and destroy supply theirs. The queue shows it once the command
    // is stored, and undoes it when the server refuses it.
    optimistic?: OptimisticRef | OptimisticRef[],
    // contested: the change can be refused for someone else's change to
    // another object, so it shows as not certain until confirmed (SYNC-G-508)
    // workspaceId: the one the change belongs to, when `optimistic` can't tell
    queueOptions?: {
      onStored?: () => void
      contested?: boolean
      workspaceId?: string | null
    }
  ): Promise<ApiResponse<T>>
}

function withOptimistic(
  optimistic: OptimisticRef | OptimisticRef[]
): CommandEnqueuer {
  return {
    enqueue: (method, path, body, _optimistic, queueOptions) =>
      useCommandQueueStore().enqueue(
        method,
        path,
        body,
        optimistic,
        queueOptions
      ),
  }
}

// The touched fields as the user saw them before the change (SYNC-G-408),
// as plain data so the command row can be stored
function baseValues(
  current: object | undefined,
  changes: object
): Record<string, unknown> {
  const base: Record<string, unknown> = {}
  const seen = (current ?? {}) as Record<string, unknown>
  for (const key of Object.keys(changes)) {
    // An editor shows a missing value as an empty text
    if (seen[key] === undefined || seen[key] === '') {
      base[key] = null
    } else {
      base[key] = seen[key]
    }
  }
  return plainCopy(base)
}

export type MutationResult<T> = { queued: false; data: T } | { queued: true }

// Said here, as it can happen to any change, also to one made by a tick or a
// button that shows no error of its own. A closed queue has its own dialog.
function reportNotStored(): void {
  if (!queueClosed.value) {
    useNotificationsStore().showError(
      "This device couldn't store your change, so it wasn't saved. Its storage may be full."
    )
  }
}

/**
 * Composable that wraps commandQueue.enqueue() with loading/error state management
 * and pool-aware optimistic update helpers.
 *
 * Returns MutationResult instead of throwing CommandQueuedError, keeping the
 * offline queueing mechanism invisible to callers.
 */
export function useMutation() {
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function mutate<T>(
    errorMessage: string,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>
  ): Promise<MutationResult<T>> {
    loading.value = true
    error.value = null
    try {
      const response = await fn(useCommandQueueStore())
      return { queued: false, data: response.data }
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        return { queued: true }
      }
      if (e instanceof ChangeNotStoredError) {
        reportNotStored()
      }
      error.value = errorMessage
      throw e
    } finally {
      loading.value = false
    }
  }

  /**
   * Optimistic create: shows a temp object until the server's arrives.
   *
   * Accepts an array when one command creates several objects at once (an
   * attendance plus its inline guest): they show and roll back together, in
   * the same workspace.
   */
  async function create<T>(
    errorMessage: string,
    tempObject: ObjectTypeMap[ObjectType] | ObjectTypeMap[ObjectType][],
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>,
    // Where the server will file the new objects, when the pool can't tell
    // from the objects themselves (SYNC-G-315)
    options: { scopes?: Scope[] } = {}
  ): Promise<MutationResult<T>> {
    const pool = useObjectPoolStore()
    const temps = Array.isArray(tempObject) ? tempObject : [tempObject]

    return mutate(errorMessage, () => {
      // The others can belong to the first, which the pool doesn't have yet
      const scopes = options.scopes ?? [pool.deriveScope(temps[0]!)]
      const refs = temps.map((temp) => createRef(temp, scopes))
      if (refs.length === 1) {
        return fn(withOptimistic(refs[0]!))
      } else {
        return fn(withOptimistic(refs))
      }
    })
  }

  /**
   * Optimistic update: shows the new values on top of the server's copy
   * until that includes them.
   *
   * `also` is what else the same command does (making the next occurrence
   * of a repeating task once it's done): shown, stored and rolled back with
   * the update. `unseen` names fields the change sets without the user
   * having looked at them (a done repeating task drops its rule): they stay
   * out of the Sync-Base, so replacing a partner's value there isn't reported
   * as overwriting it.
   * `seen` holds the values the user had in front of them, at least of the
   * changed fields, for an editor where those can differ from the current ones.
   */
  async function update<T>(
    errorMessage: string,
    objectType: ObjectType,
    objectId: string,
    changes: Partial<ObjectTypeMap[typeof objectType]>,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>,
    {
      also = [],
      unseen = [],
      seen,
    }: {
      also?: OptimisticRef[]
      unseen?: string[]
      seen?: Partial<ObjectTypeMap[ObjectType]>
    } = {}
  ): Promise<MutationResult<T>> {
    const pool = useObjectPoolStore()
    const replaced = baseValues(pool.get(objectType, objectId), changes)
    let base = { ...replaced }
    if (seen) {
      base = baseValues(seen, changes)
    }
    for (const key of unseen) {
      delete base[key]
    }
    const updateRef = {
      ...overlayRef(objectType, objectId, { changes }),
      intent: {
        name: `${objectType}.update`,
        version: 1,
        args: plainCopy(changes),
      },
      base,
      replaced,
    }
    let optimistic: OptimisticRef | OptimisticRef[]
    if (also.length === 0) {
      optimistic = updateRef
    } else {
      optimistic = [updateRef, ...also]
    }

    const result = await mutate(errorMessage, () =>
      fn(withOptimistic(optimistic))
    )
    if (!result.queued) {
      // The command queue imported the response's server copy, which
      // already includes this change, so its overlays can go now. This ends
      // them early but doesn't count as confirmation: the queue tracks the
      // mutation until a sync message includes it (SYNC-G-407).
      for (const ref of [updateRef, ...also]) {
        if (ref.kind === 'update') pool.removePending(ref.pendingId)
      }
    }
    return result
  }

  /** Optimistic delete: hides the object and its children. */
  async function destroy<T>(
    errorMessage: string,
    objectType: ObjectType,
    objectId: string,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>
  ): Promise<MutationResult<T>> {
    const optimistic = destroyRef(objectType, objectId)
    return mutate(errorMessage, () => fn(withOptimistic(optimistic)))
  }

  return { loading, error, mutate, create, update, destroy }
}
