import type { OptimisticRef, PendingOverlay } from '@/api/commandDb'
import type { Scope } from '@/api/scope'
import type { ObjectType, PoolObject } from '@/types/pool'
import { plainCopy } from '@/utils/plainCopy'
import { useObjectPoolStore, type RemovedEntry } from './objectPool'

type DestroyRef = Extract<OptimisticRef, { kind: 'destroy' }>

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
): DestroyRef {
  return destroyOf(useObjectPoolStore().cascadeOf(objectType, objectId))
}

// A deletion of exactly these
export function destroyOf(removed: RemovedEntry[]): DestroyRef {
  return { kind: 'destroy', removed, cached: true }
}

export function destroyedIds(ref: DestroyRef): string[] {
  return ref.removed.map((entry) => entry.object.id)
}

// Shows what a command did, once it is stored (SYNC-G-101). Again too: what
// is still shown stays as it is. `mutationId` is the number a creation was
// sent with, if it was (SYNC-G-304).
export function showChange(ref: OptimisticRef, mutationId: number | null) {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    pool.markTemp(ref.objectId, mutationId)
    if (ref.object && !pool.getServer(ref.objectType, ref.objectId)) {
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
    // First, so that putting back what an older build took out isn't seen
    pool.hide(ref.removed.map(({ object }) => object))
    if (!ref.cached) {
      importRemoved(ref.removed)
    }
  }
}

function importRemoved(removed: RemovedEntry[]): void {
  const pool = useObjectPoolStore()
  for (const { object, scopes } of removed) {
    if (!pool.getServer(object.objectType, object.id)) {
      for (const scope of scopes) {
        pool.set(object, { scope })
      }
    }
  }
}

export function undoChange(ref: OptimisticRef): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    if (pool.getServer(ref.objectType, ref.objectId)) {
      pool.cascadeRemove(ref.objectType, ref.objectId)
    } else {
      pool.removeCached(ref.objectType, ref.objectId, ref.scopes ?? [])
    }
  } else if (ref.kind === 'update') {
    pool.removePending(ref.pendingId)
  } else {
    pool.unhide(destroyedIds(ref))
  }
}
