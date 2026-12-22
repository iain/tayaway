import { ref } from 'vue'
import { useCommandQueueStore, CommandQueuedError } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import type { OptimisticRef } from '@/api/commandDb'
import type { ApiResponse } from '@/api/client'
import type { ObjectType, ObjectTypeMap, PoolObject } from '@/types/pool'
import { once } from '@/utils/once'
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

// Changes and values are JSON data; a JSON copy also drops Vue's reactive
// proxies, which IndexedDB can't store
function plainCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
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

  async function mutate<T>(
    errorMessage: string,
    fn: (commandQueue: CommandEnqueuer) => Promise<ApiResponse<T>>
  ): Promise<MutationResult<T>> {
    loading.value = true
    error.value = null
    try {
      const commandQueue = useCommandQueueStore()
      const response = await fn(commandQueue)
      return { queued: false, data: response.data }
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        return { queued: true }
      }
      error.value = errorMessage
      throw e
    } finally {
      loading.value = false
    }
  }

  /**
   * Optimistic create: adds a temp object to the pool once the command is
   * stored, then fires the API call.
   * On success: server response auto-imports via client interceptor, replacing temp.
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
    // Stored with the command, so the queue can show the object again
    // before the user's workspaces have loaded (SYNC-G-108)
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

    loading.value = true
    error.value = null
    try {
      const commandQueue = useCommandQueueStore()
      const refs = temps.map((temp): OptimisticRef => ({
        kind: 'create',
        objectType: temp.objectType,
        objectId: temp.id,
        object: plainCopy(temp),
        scopes: scopesFor(temp),
      }))
      const response = await fn(
        withOptimistic(
          commandQueue,
          refs.length === 1 ? refs[0]! : refs,
          show.run
        )
      )
      show.run()
      return { queued: false, data: response.data }
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        show.run()
        return { queued: true }
      }
      for (const temp of temps) {
        pool.cascadeRemove(temp.objectType, temp.id)
      }
      error.value = errorMessage
      throw e
    } finally {
      loading.value = false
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
    const createRefs = creates.map((temp): OptimisticRef => ({
      kind: 'create',
      objectType: temp.objectType,
      objectId: temp.id,
      object: plainCopy(temp),
      scopes: [pool.deriveScope(temp)],
    }))
    let optimistic: OptimisticRef | OptimisticRef[]
    if (createRefs.length === 0) {
      optimistic = updateRef
    } else {
      optimistic = [updateRef, ...createRefs]
    }

    loading.value = true
    error.value = null
    try {
      const commandQueue = useCommandQueueStore()
      const response = await fn(
        withOptimistic(commandQueue, optimistic, show.run)
      )
      // The command queue imported the response's server copy, which
      // already includes this change, so the overlay can go now. This ends
      // the overlay early but doesn't count as confirmation: the queue
      // tracks the mutation until a sync message includes it (SYNC-G-407).
      pool.removePending(pendingId)
      return { queued: false, data: response.data }
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        show.run()
        return { queued: true }
      }
      pool.removePending(pendingId)
      for (const temp of creates) {
        pool.cascadeRemove(temp.objectType, temp.id)
      }
      error.value = errorMessage
      throw e
    } finally {
      loading.value = false
    }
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

    loading.value = true
    error.value = null
    const sessionChangedSince = watchForSessionChange()
    try {
      const commandQueue = useCommandQueueStore()
      const response = await fn(
        withOptimistic(
          commandQueue,
          { kind: 'destroy', removed: removedObjects },
          show.run
        )
      )
      show.run()
      return { queued: false, data: response.data }
    } catch (e) {
      if (e instanceof CommandQueuedError) {
        show.run()
        return { queued: true }
      }
      // Restore each removed object to every scope it came from. The pool
      // tracks scope membership per object, so callers don't have to.
      // Objects still present stay as they are. Not when the session ended
      // meanwhile: the pool may be another user's by now.
      if (!sessionChangedSince()) {
        pool.restore(removedObjects)
      }
      error.value = errorMessage
      throw e
    } finally {
      loading.value = false
    }
  }

  return { loading, error, mutate, create, update, destroy }
}
