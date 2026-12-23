import { ref } from 'vue'
import { useCommandQueueStore, CommandQueuedError } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import type { OptimisticRef } from '@/api/commandDb'
import type { ApiResponse } from '@/api/client'
import type { ObjectType, ObjectTypeMap, PoolObject } from '@/types/pool'
import { once } from '@/utils/once'
import { plainCopy } from '@/utils/plainCopy'
import type { Scope } from '@/api/scope'
import { watchForSessionChange } from '@/api/signIns'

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
    // For `mutate` callers that manage their own overlays; update and
    // destroy supply theirs. Such callers show their change in onStored,
    // as create, update and destroy do (SYNC-G-101)
    optimistic?: OptimisticRef | OptimisticRef[],
    // contested: the change can be refused for someone else's change to
    // another object, so it shows as not certain until confirmed (SYNC-G-508)
    // workspaceId: the one the change was made in, for a retry
    queueOptions?: {
      onStored?: () => void
      contested?: boolean
      workspaceId?: string | null
    }
  ): Promise<ApiResponse<T>>
}

// `onStored` applies the optimistic change once the command is stored, so
// nothing the user sees is lost if the app closes at once (SYNC-G-101)
function withOptimistic(
  queue: ReturnType<typeof useCommandQueueStore>,
  optimistic: OptimisticRef | OptimisticRef[],
  onStored: () => void
): CommandEnqueuer {
  return {
    enqueue: (method, path, body, _optimistic, queueOptions) =>
      queue.enqueue(method, path, body, optimistic, {
        contested: queueOptions?.contested,
        workspaceId: queueOptions?.workspaceId,
        onStored: () => {
          onStored()
          queueOptions?.onStored?.()
        },
      }),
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
    base[key] = seen[key] ?? null
  }
  return plainCopy(base)
}

// The object as well as the ids, so the queue can show it again before the
// user's workspaces have loaded (SYNC-G-108)
function createRef(object: PoolObject, scopes: Scope[]): OptimisticRef {
  return {
    kind: 'create',
    objectType: object.objectType,
    objectId: object.id,
    object: plainCopy(object),
    scopes,
  }
}

// What a change does to the screen once its request ended
interface Outcome {
  onSuccess?: () => void
  onQueued?: () => void
  undo?: () => void
}

export type MutationResult<T> = { queued: false; data: T } | { queued: true }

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

  async function attempt<T>(
    errorMessage: string,
    send: () => Promise<ApiResponse<T>>,
    { onSuccess, onQueued, undo }: Outcome = {}
  ): Promise<MutationResult<T>> {
    loading.value = true
    error.value = null
    try {
      const response = await send()
      onSuccess?.()
      return { queued: false, data: response.data }
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        onQueued?.()
        return { queued: true }
      }
      undo?.()
      error.value = errorMessage
      throw e
    } finally {
      loading.value = false
    }
  }

  function mutate<T>(
    errorMessage: string,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>
  ): Promise<MutationResult<T>> {
    return attempt(errorMessage, () => fn(useCommandQueueStore()))
  }

  /**
   * Optimistic create: adds a temp object to the pool once the command is
   * stored, then fires the API call.
   * On success: the command queue imports the response, which replaces the temp.
   * On queued: keeps optimistic state.
   * On error: removes the temp object and rethrows.
   *
   * Accepts an array when one command creates several objects at once (an
   * attendance plus its inline guest) — all temps are inserted before the
   * call and all roll back together on a hard error.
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
    function scopesFor(temp: PoolObject): Scope[] {
      if (options.scopes) {
        return [...options.scopes]
      } else {
        return [pool.deriveScope(temp)]
      }
    }
    const show = once(() => {
      for (const temp of temps) {
        if (options.scopes) {
          for (const scope of options.scopes) {
            pool.set(temp, { isTemp: true, scope })
          }
        } else {
          pool.set(temp, { isTemp: true })
        }
      }
    })

    function send(): Promise<ApiResponse<T>> {
      const refs = temps.map((temp) => createRef(temp, scopesFor(temp)))
      return fn(
        withOptimistic(
          useCommandQueueStore(),
          refs.length === 1 ? refs[0]! : refs,
          show.run
        )
      )
    }

    return attempt(errorMessage, send, {
      onSuccess: show.run,
      onQueued: show.run,
      undo: () => removeAll(temps),
    })
  }

  function removeAll(temps: PoolObject[]): void {
    const pool = useObjectPoolStore()
    for (const temp of temps) {
      pool.cascadeRemove(temp.objectType, temp.id)
    }
  }

  /**
   * Optimistic update: adds pending changes to the pool once the command is
   * stored, then fires the API call.
   * On success: the response's server copy is imported, and the pending change dropped.
   * On queued: keeps pending state.
   * On error: removes pending changes and rethrows.
   *
   * `creates` are objects the same command makes (the next occurrence of
   * a repeating task once it's done): shown, stored and rolled back with
   * the update, as `create` does for its own. `unseen` names fields the
   * change sets without the user having looked at them (a done repeating
   * task drops its rule): they stay out of the Sync-Base, so replacing a
   * partner's value there isn't reported as overwriting it.
   */
  async function update<T>(
    errorMessage: string,
    objectType: ObjectType,
    objectId: string,
    changes: Partial<ObjectTypeMap[typeof objectType]>,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>,
    {
      creates = [],
      unseen = [],
    }: { creates?: ObjectTypeMap[ObjectType][]; unseen?: string[] } = {}
  ): Promise<MutationResult<T>> {
    const pool = useObjectPoolStore()
    const base = baseValues(pool.get(objectType, objectId), changes)
    for (const key of unseen) {
      delete base[key]
    }
    const pendingId = pool.newPendingId()
    const show = once(() => {
      pool.addPending(objectType, objectId, changes, undefined, pendingId)
      for (const temp of creates) {
        pool.set(temp, { isTemp: true })
      }
    })
    const updateRef: OptimisticRef = {
      kind: 'update',
      objectType,
      objectId,
      pendingId,
      intent: {
        name: `${objectType}.update`,
        version: 1,
        args: plainCopy(changes),
      },
      base,
      overlay: { changes: plainCopy(changes) },
    }
    const createRefs = creates.map((temp) =>
      createRef(temp, [pool.deriveScope(temp)])
    )
    let optimistic: OptimisticRef | OptimisticRef[]
    if (createRefs.length === 0) {
      optimistic = updateRef
    } else {
      optimistic = [updateRef, ...createRefs]
    }

    function send(): Promise<ApiResponse<T>> {
      return fn(withOptimistic(useCommandQueueStore(), optimistic, show.run))
    }

    return attempt(errorMessage, send, {
      // The command queue imported the response's server copy, which
      // already includes this change, so the overlay can go now. This ends
      // the overlay early but doesn't count as confirmation: the queue
      // tracks the mutation until a sync message includes it (SYNC-G-407).
      onSuccess: () => pool.removePending(pendingId),
      onQueued: show.run,
      undo: () => {
        pool.removePending(pendingId)
        removeAll(creates)
      },
    })
  }

  /**
   * Optimistic delete: removes the object from the pool once the command is
   * stored, then fires the API call.
   * On success: object stays removed.
   * On queued: object stays removed.
   * On error: restores the object and rethrows.
   */
  async function destroy<T>(
    errorMessage: string,
    objectType: ObjectType,
    objectId: string,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>
  ): Promise<MutationResult<T>> {
    const pool = useObjectPoolStore()
    // The parent and all its children, saved for rollback
    const removedObjects = pool.cascadeOf(objectType, objectId)
    const show = once(() => {
      pool.cascadeRemove(objectType, objectId)
    })

    const sessionChangedSince = watchForSessionChange()

    function send(): Promise<ApiResponse<T>> {
      return fn(
        withOptimistic(
          useCommandQueueStore(),
          { kind: 'destroy', removed: removedObjects },
          show.run
        )
      )
    }

    return attempt(errorMessage, send, {
      onSuccess: show.run,
      onQueued: show.run,
      undo: () => {
        // Not when the session ended meanwhile: the pool may be another
        // user's by now
        if (!sessionChangedSince()) {
          pool.restore(removedObjects)
        }
      },
    })
  }

  return { loading, error, mutate, create, update, destroy }
}
