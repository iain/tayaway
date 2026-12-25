import type { OptimisticRef, PendingOverlay } from '@/api/commandDb'
import type { Scope } from '@/api/scope'
import type { ObjectType, PoolObject } from '@/types/pool'
import { plainCopy } from '@/utils/plainCopy'
import { useObjectPoolStore } from './objectPool'

// A command's refs as a list: it is stored with one, several or none
export function optimisticRefs(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): OptimisticRef[] {
  if (optimistic === undefined) {
    return []
  } else if (Array.isArray(optimistic)) {
    return optimistic
  } else {
    return [optimistic]
  }
}

// A new object. The object as well as its id, and where it is filed, so it
// can be shown again before the user's workspaces have loaded (SYNC-G-108).
export function createRef(object: PoolObject, scopes: Scope[]): OptimisticRef {
  return {
    kind: 'create',
    objectType: object.objectType,
    objectId: object.id,
    object: plainCopy(object),
    scopes: [...scopes],
  }
}

// New values on top of an object, until the server confirms them
export function overlayRef(
  objectType: ObjectType,
  objectId: string,
  overlay: PendingOverlay
): Extract<OptimisticRef, { kind: 'update' }> {
  return {
    kind: 'update',
    objectType,
    objectId,
    pendingId: useObjectPoolStore().newPendingId(),
    overlay: plainCopy(overlay),
  }
}

// A deletion, of the object and its children
export function destroyRef(
  objectType: ObjectType,
  objectId: string
): Extract<OptimisticRef, { kind: 'destroy' }> {
  return {
    kind: 'destroy',
    removed: useObjectPoolStore().cascadeOf(objectType, objectId),
  }
}

export function destroyedIds(
  ref: Extract<OptimisticRef, { kind: 'destroy' }>
): string[] {
  return ref.removed.map((entry) => entry.object.id)
}

// Shows what a command did, once it is stored (SYNC-G-101). Again too: what
// is still shown stays as it is. `mutationId` is the number a creation was
// sent with, if it was (SYNC-G-304).
export function showChange(ref: OptimisticRef, mutationId: number | null) {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    pool.markTemp(ref.objectId, mutationId)
    if (ref.object && !pool.get(ref.objectType, ref.objectId)) {
      for (const scope of ref.scopes ?? [undefined]) {
        pool.set(ref.object, { scope })
      }
    }
  } else if (ref.kind === 'update') {
    if (ref.overlay && !pool.hasPendingUpdate(ref.pendingId)) {
      pool.addPending(
        ref.objectType,
        ref.objectId,
        ref.overlay.changes,
        ref.overlay.intent,
        ref.pendingId
      )
    }
  } else {
    // Until its outcome is known, a full sync still has what was deleted
    pool.markPendingDestroy(destroyedIds(ref))
    // Only what was recorded, as undoing can't bring back anything else
    for (const { object } of ref.removed) {
      pool.hide(object)
    }
  }
}

// Puts back only what this pool hides: it may be another user's since
// (SYNC-G-106), or show another workspace. `evenIfNotHidden` is for the tab
// that heard the refusal, as the one that made the change may be closed.
export function undoChange(ref: OptimisticRef, evenIfNotHidden = false): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    if (pool.get(ref.objectType, ref.objectId)) {
      pool.cascadeRemove(ref.objectType, ref.objectId)
    } else {
      pool.removeCached(ref.objectType, ref.objectId, ref.scopes ?? [])
    }
  } else if (ref.kind === 'update') {
    pool.removePending(ref.pendingId)
  } else {
    const restorable = ref.removed.filter(
      ({ object }) =>
        !pool.wasDeletedMeanwhile(object.id) &&
        (evenIfNotHidden || pool.isPendingDestroy(object.id))
    )
    pool.clearPendingDestroy(destroyedIds(ref))
    pool.restore(restorable)
  }
}
