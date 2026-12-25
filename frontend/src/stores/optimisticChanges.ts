import type { OptimisticRef, PendingOverlay } from '@/api/commandDb'
import { activeScopeId } from '@/api/activeScope'
import { Scope } from '@/api/scope'
import { emitCursorDropped } from '@/api/syncEvents'
import type { ObjectType, PoolObject } from '@/types/pool'
import { plainCopy } from '@/utils/plainCopy'
import { useObjectPoolStore, type RemovedEntry } from './objectPool'

type CreateRef = Extract<OptimisticRef, { kind: 'create' }>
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

// Shows what a command did, once it is stored (SYNC-G-101)
export function showChange(ref: OptimisticRef): void {
  show(ref, null, { memoryOnly: false })
}

// Shows it again, after a restart or in a workspace that opens. What is still
// shown stays as it is, and so does the cache, which can have a newer copy
// from the server. `mutationId` is the number a creation was sent with, if it
// was (SYNC-G-304).
export function showChangeAgain(
  ref: OptimisticRef,
  mutationId: number | null
): void {
  show(ref, mutationId, { memoryOnly: true })
}

function show(
  ref: OptimisticRef,
  mutationId: number | null,
  { memoryOnly }: { memoryOnly: boolean }
): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    if (!holdsServerCopy(ref)) {
      pool.markTemp(ref.objectId, mutationId)
    }
    if (ref.object) {
      pool.addIfMissing(ref.object, ref.scopes ?? [undefined], { memoryOnly })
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

// Another tab can have cached what the server made of a creation that is still
// queued. Only the server gives it another time than the change itself did.
function holdsServerCopy({ objectType, objectId, object }: CreateRef): boolean {
  const held = useObjectPoolStore().getServer(objectType, objectId)
  if (held && object) {
    return held.updatedAt !== object.updatedAt
  } else {
    return false
  }
}

// Not into another workspace, whose cache can have a newer version. Opening
// that one shows its waiting changes again.
function importRemoved(removed: RemovedEntry[]): void {
  for (const { object, scopes } of removed) {
    useObjectPoolStore().addIfMissing(
      object,
      scopes.filter((scope) => !isOfClosedWorkspace(scope))
    )
  }
}

function isOfClosedWorkspace(scope: Scope): boolean {
  const open = activeScopeId()
  const workspaceId = Scope.workspaceId(scope)
  return open !== null && workspaceId !== null && workspaceId !== open
}

// An older build took these out of the cache, and its cursor is past them:
// their workspace has to load whole when it opens
function reloadClosedWorkspaces(removed: RemovedEntry[]): void {
  const closed = removed
    .flatMap(({ scopes }) => scopes)
    .filter(isOfClosedWorkspace)
  for (const scope of new Set(closed)) {
    emitCursorDropped(`workspace:${Scope.workspaceId(scope)}`)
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
    pool.unhide(idsOf(ref.removed))
    if (!ref.cached) {
      reloadClosedWorkspaces(ref.removed)
    }
  }
}
