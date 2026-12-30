import type {
  OptimisticRef,
  PendingOverlay,
  StoredCommand,
} from '@/api/commandDb'
import { activeScopeId } from '@/api/activeScope'
import { Scope } from '@/api/scope'
import type { ObjectType, PoolObject } from '@/types/pool'
import { plainCopy } from '@/utils/plainCopy'
import { useObjectPoolStore, type RemovedEntry } from './objectPool'
import { useWebSocketStore } from './websocket'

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

// What a command deleted
export function removedBy(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): RemovedEntry[] {
  return optimisticRefs(optimistic).flatMap((ref) => {
    if (ref.kind === 'destroy') {
      return ref.removed
    } else {
      return []
    }
  })
}

export function idsOf(removed: RemovedEntry[]): string[] {
  return removed.map(({ object }) => object.id)
}

// The workspace a command belongs to: that of the first thing it changes that
// is in one. The one the user is in when that says nothing.
export function workspaceOf(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): string | null {
  const workspaceIds = optimisticRefs(optimistic)
    .flatMap(scopesOfRef)
    .map(Scope.workspaceId)
  return workspaceIds.find((id) => id !== null) ?? activeScopeId()
}

function scopesOfRef(ref: OptimisticRef): Scope[] {
  if (ref.kind === 'create') {
    return ref.scopes ?? []
  } else if (ref.kind === 'update') {
    return useObjectPoolStore().scopesOf(ref.objectId)
  } else {
    return ref.removed.flatMap(({ scopes }) => scopes)
  }
}

// Shows what a command did, once it is stored (SYNC-G-101). Again too: what
// is still shown stays as it is. `mutationId` is the number a creation was
// sent with, if it was (SYNC-G-304).
export function showChange(
  ref: OptimisticRef,
  mutationId: number | null = null
): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    if (ref.object && !pool.getServer(ref.objectType, ref.objectId)) {
      for (const scope of ref.scopes ?? [undefined]) {
        pool.set(ref.object, { scope, isTemp: true })
      }
    }
    // Else it is the server's copy
    if (pool.isTemp(ref.objectId)) {
      pool.markTemp(ref.objectId, mutationId)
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

// Only what it did to objects the cache has, for a start that is still reading
// it
export function showOnCachedObjects(ref: OptimisticRef): void {
  if (ref.kind === 'update') {
    showChange(ref)
  } else if (ref.kind === 'destroy') {
    useObjectPoolStore().hide(ref.removed.map(({ object }) => object))
  }
}

// A creation from before its scopes were stored waits for the queue to start
export function showCreationsOf({
  optimistic,
  mutationId,
}: Pick<StoredCommand, 'optimistic' | 'mutationId'>): void {
  for (const ref of optimisticRefs(optimistic)) {
    if (ref.kind === 'create' && ref.scopes) {
      showChange(ref, mutationId)
    }
  }
}

// Not into a workspace still to be loaded, whose cache can have a newer
// version. Opening that one shows its waiting changes again.
function importRemoved(removed: RemovedEntry[]): void {
  for (const { object, scopes } of removed) {
    useObjectPoolStore().addIfMissing(
      object,
      scopes.filter((scope) => !isStillToOpen(scope))
    )
  }
}

function isStillToOpen(scope: Scope): boolean {
  const showing = activeScopeId()
  const workspaceId = Scope.workspaceId(scope)
  return (
    showing !== null &&
    workspaceId !== null &&
    !useWebSocketStore().follows(scope)
  )
}

// An older build took these out of the cache, and its cursor is past them:
// their workspace has to load whole, unless it did already
function reloadWorkspacesToLoad(removed: RemovedEntry[]): void {
  const toLoad = removed
    .flatMap(({ scopes }) => scopes)
    .filter(
      (scope) =>
        Scope.workspaceId(scope) !== null &&
        !useWebSocketStore().hasArrived(scope)
    )
  for (const scope of new Set(toLoad)) {
    useWebSocketStore().dropCursor(scope)
  }
}

export function undoChange(ref: OptimisticRef): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    // Else it is the server's copy
    if (pool.isTemp(ref.objectId)) {
      pool.cascadeRemove(ref.objectType, ref.objectId)
    }
  } else if (ref.kind === 'update') {
    pool.removePending(ref.pendingId)
  } else {
    pool.unhide(idsOf(ref.removed))
    if (!ref.cached) {
      reloadWorkspacesToLoad(ref.removed)
    }
  }
}
