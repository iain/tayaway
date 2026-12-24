import { ref, toRaw } from 'vue'
import { defineStore } from 'pinia'
import { applyIntent, type IntentRef } from '@/api/intents'
import {
  OBJECT_TYPES,
  type ObjectType,
  type ObjectTypeMap,
  type PoolObject,
  type PendingUpdate,
} from '@/types/pool'
import type { PoolUpdate } from '@/types/poolUpdate'
import { Scope } from '@/api/scope'
import { useWorkspaceStore } from './workspace'

export { Scope }

// The server stamps rows to the microsecond; optimistic and older cached
// stamps have milliseconds. Padding the fraction makes them comparable as
// strings.
function toMicroseconds(timestamp: string): string {
  return timestamp.replace(
    /\.(\d+)Z$/,
    (_, fraction: string) => `.${fraction.padEnd(6, '0')}Z`
  )
}

function isNewer(a: string, b: string): boolean {
  return toMicroseconds(a) > toMicroseconds(b)
}

// A copy carrying viewer-scoped `permissions` is strictly more complete than
// one without, at the same version. The personal and workspace syncs serialize
// the same workspace/member row without and with permissions respectively
// (permissions depend on the viewer's membership, which only the workspace-
// scoped path attaches), and both share the row's updatedAt. Without this,
// whichever copy lands first wins the tie and the permissioned one can be
// dropped — hiding permission-gated UI like the Invite Members button.
//
// The equal-updatedAt guard is load-bearing: because the merge replaces the
// whole object, an *older* permissioned copy must never win over a *newer*
// permissionless one, or the newer field data would revert too. The one place
// a confirmation legitimately arrives older than what it replaces — an
// optimistic create whose temp was stamped with a browser clock running ahead
// of the server — is handled separately by the temp-confirmation path in
// importObjects, which knows the temp's data was never authoritative.
function upgradesPermissions(
  incoming: PoolObject,
  existing: PoolObject
): boolean {
  return (
    incoming.updatedAt === existing.updatedAt &&
    incoming.permissions != null &&
    existing.permissions == null
  )
}

function resetsPermissions(
  incoming: PoolObject,
  existing: PoolObject
): boolean {
  return (
    incoming.updatedAt === existing.updatedAt && incoming.permissions != null
  )
}

// For copies that carry the user's permissions as they are now
function supersedes(incoming: PoolObject, existing: PoolObject): boolean {
  return (
    isNewer(incoming.updatedAt, existing.updatedAt) ||
    resetsPermissions(incoming, existing)
  )
}

/** A removed object plus the set of scopes it was in, so callers can
 *  restore it correctly on rollback. */
export interface RemovedEntry {
  object: PoolObject
  scopes: Scope[]
}

// Generate unique ID for pending updates
let pendingIdCounter = 0
function generatePendingId(): string {
  return `pending_${++pendingIdCounter}_${Date.now()}`
}

// Pool change notification types. Every event that creates or updates data
// carries a `scope` so the persistence layer can route to the right cache
// bucket without re-deriving anything. `remove` carries the set of scopes
// the object was in so the cache can clean up every bucket it occupied.
export interface PoolChangeImport {
  type: 'import'
  scope: Scope
  objects: PoolObject[]
  // Stored already, as it is where they came from
  fromCache: boolean
}

export interface PoolChangeSet {
  type: 'set'
  scope: Scope
  object: PoolObject
}

export interface PoolChangeRemove {
  type: 'remove'
  objectType: ObjectType
  id: string
  scopes: Scope[]
}

export interface PoolChangeReplaceScope {
  type: 'replaceScope'
  scope: Scope
  objects: PoolObject[]
}

export interface PoolChangeClearScope {
  type: 'clearScope'
  scope: Scope
}

// The user lost the scope (SYNC-G-701): unlike a cleared scope, which a
// workspace switch only sets aside, its stored copy goes too
export interface PoolChangeForgetScope {
  type: 'forgetScope'
  scope: Scope
}

export type PoolChange =
  | PoolChangeImport
  | PoolChangeSet
  | PoolChangeRemove
  | PoolChangeReplaceScope
  | PoolChangeClearScope
  | PoolChangeForgetScope

type PoolChangeCallback = (change: PoolChange) => void

const changeCallbacks = new Set<PoolChangeCallback>()

export function onPoolChange(callback: PoolChangeCallback): void {
  changeCallbacks.add(callback)
}

export function offPoolChange(callback: PoolChangeCallback): void {
  changeCallbacks.delete(callback)
}

function notifyChange(change: PoolChange): void {
  for (const callback of changeCallbacks) {
    callback(change)
  }
}

// A pending update's effect on `current`: recomputed from its intent when
// it has one this build knows (SYNC-G-404), else the recorded changes
function changesOf(
  update: PendingUpdate,
  current: PoolObject
): Partial<PoolObject> {
  if (update.intent) {
    const recomputed = applyIntent(update.intent, current)
    if (recomputed) return recomputed
  }
  return update.changes as Partial<PoolObject>
}

function createEmptyStorage(): Map<ObjectType, Map<string, PoolObject>> {
  return new Map(OBJECT_TYPES.map((type) => [type, new Map()]))
}

// Cascade relationships: parent type → [{ childType, foreignKey }]
const CASCADE_RULES: Partial<
  Record<ObjectType, { childType: ObjectType; foreignKey: string }[]>
> = {
  event: [
    { childType: 'datePoll', foreignKey: 'eventId' },
    { childType: 'attendance', foreignKey: 'eventId' },
    { childType: 'expense', foreignKey: 'eventId' },
    { childType: 'settlement', foreignKey: 'eventId' },
    { childType: 'choreRoster', foreignKey: 'eventId' },
  ],
  workspace: [{ childType: 'guest', foreignKey: 'workspaceId' }],
  datePoll: [{ childType: 'dateRange', foreignKey: 'datePollId' }],
  dateRange: [{ childType: 'vote', foreignKey: 'dateRangeId' }],
  settlement: [{ childType: 'settlementTransfer', foreignKey: 'settlementId' }],
  choreRoster: [{ childType: 'chore', foreignKey: 'choreRosterId' }],
  chore: [{ childType: 'choreAssignment', foreignKey: 'choreId' }],
  taskList: [{ childType: 'taskItem', foreignKey: 'taskListId' }],
  taskItem: [{ childType: 'taskAlert', foreignKey: 'taskItemId' }],
  expense: [{ childType: 'expenseParticipant', foreignKey: 'expenseId' }],
}

// Reverse index for O(1) cascade lookups.
// Structure: Map<"childType:foreignKey", Map<parentId, Set<childId>>>
// One entry per cascade rule. Maintained in sync with the object pool.
type ReverseIndexKey = string // `${childType}:${foreignKey}`
type ReverseIndex = Map<ReverseIndexKey, Map<string, Set<string>>>

// Pre-compute a lookup from childType → rules that reference it (one child
// type can be referenced by at most one parent, but we store as array for
// generality and to match CASCADE_RULES structure).
interface ChildRuleRef {
  childType: ObjectType
  foreignKey: string
  indexKey: ReverseIndexKey
}

const CHILD_RULE_REFS: Partial<Record<ObjectType, ChildRuleRef[]>> = {}
for (const [, rules] of Object.entries(CASCADE_RULES) as [
  ObjectType,
  { childType: ObjectType; foreignKey: string }[],
][]) {
  for (const rule of rules) {
    const ref: ChildRuleRef = {
      childType: rule.childType,
      foreignKey: rule.foreignKey,
      indexKey: `${rule.childType}:${rule.foreignKey}`,
    }
    // Stryker disable next-line ArrayDeclaration: a ref without a foreign key matches no parent
    const refs = CHILD_RULE_REFS[rule.childType] ?? []
    refs.push(ref)
    CHILD_RULE_REFS[rule.childType] = refs
  }
}

function createEmptyReverseIndex(): ReverseIndex {
  const refs = Object.values(CHILD_RULE_REFS).flat()
  return new Map(refs.map((ref) => [ref.indexKey, new Map()]))
}

// Add a child object to the reverse index
function reverseIndexAdd(index: ReverseIndex, obj: PoolObject): void {
  const refs = CHILD_RULE_REFS[obj.objectType]
  if (!refs) return
  const raw = obj as unknown as Record<string, unknown>
  for (const ref of refs) {
    const parentId = raw[ref.foreignKey] as string | null | undefined
    // Stryker disable next-line ConditionalExpression: nothing looks up children of no parent
    if (!parentId) continue
    const parentMap = index.get(ref.indexKey)!
    const childSet = parentMap.get(parentId) ?? new Set()
    childSet.add(obj.id)
    parentMap.set(parentId, childSet)
  }
}

// Remove a child object from the reverse index.
// oldObj is the previous version of the object (needed to get the old FK value).
function reverseIndexRemove(index: ReverseIndex, obj: PoolObject): void {
  const refs = CHILD_RULE_REFS[obj.objectType]
  if (!refs) return
  const raw = obj as unknown as Record<string, unknown>
  for (const ref of refs) {
    const parentId = raw[ref.foreignKey] as string | null | undefined
    // Stryker disable next-line ConditionalExpression: nothing looks up children of no parent
    if (!parentId) continue
    const parentMap = index.get(ref.indexKey)!
    // Every object in the pool was added to the index
    const childSet = parentMap.get(parentId)!
    childSet.delete(obj.id)
    // Stryker disable next-line ConditionalExpression,CallExpression,EqualityOperator: memory only; an empty set reads as none
    if (childSet.size === 0) parentMap.delete(parentId)
  }
}

// Look up child IDs for a given parent in the reverse index
function reverseIndexChildren(
  index: ReverseIndex,
  childType: ObjectType,
  foreignKey: string,
  parentId: string
): Set<string> {
  const key: ReverseIndexKey = `${childType}:${foreignKey}`
  return index.get(key)!.get(parentId) ?? new Set()
}

export type ReadTransform = <T extends ObjectType>(
  type: T,
  obj: ObjectTypeMap[T]
) => ObjectTypeMap[T]

// Stryker disable next-line StringLiteral: the id only names the store in devtools
export const useObjectPoolStore = defineStore('objectPool', () => {
  // Storage: Map<ObjectType, Map<id, object>>
  const objects = ref(createEmptyStorage())

  // Reverse index for O(1) cascade lookups: childType:foreignKey → parentId → Set<childId>
  const cascadeIndex = createEmptyReverseIndex()

  // Transform applied to all consumer-facing reads (get/getAll).
  // No-op by default; will become the decryption layer.
  const readTransform = ref<ReadTransform | null>(null)

  // Tracks how many times setReadTransform has been called so the getAll
  // cache can be invalidated when the transform changes.
  let transformVersion = 0

  function setReadTransform(transform: ReadTransform): void {
    readTransform.value = transform
    // Stryker disable next-line UpdateOperator: any change of version empties the cache
    transformVersion++
  }

  function applyTransform<T extends ObjectType>(
    type: T,
    obj: ObjectTypeMap[T]
  ): ObjectTypeMap[T] {
    return readTransform.value ? readTransform.value(type, obj) : obj
  }

  // Pending optimistic updates: Map<"type:id", PendingUpdate[]>
  const pendingUpdates = ref(new Map<string, PendingUpdate[]>())

  // Reverse index: pendingId → pendingKey for O(1) lookup in removePending
  const pendingIdToKey = new Map<string, string>()

  // IDs of temp objects inserted via set() whose create commands are still in
  // the command queue (not yet confirmed by the server). Cleared when the
  // server confirms the object via importObjects() or replaceScope(). Used by
  // replaceScope() to distinguish temp objects (which must survive a full
  // sync) from server-confirmed objects that have since been deleted on the
  // server. Each maps to its create's mutation number once sent, null
  // before: a reset that includes that mutation and lacks the object means
  // it was deleted since (SYNC-G-304).
  const tempObjectIds = new Map<string, number | null>()

  // Ids whose optimistic destroy is still queued for replay. Imports and
  // replace re-inserts put them aside: a reconciliation full sync re-delivers
  // the not-yet-deleted row, and resurrecting it while its DELETE waits to
  // replay flip-flops the UI. The command queue marks these around the
  // destroy command's lifecycle (rollback restore() is unaffected — it
  // goes through set()).
  const pendingDestroyIds = new Set<string>()

  // Those of them the server deleted meanwhile, so that undoing the user's
  // own deletion doesn't bring them back
  const deletedMeanwhile = new Set<string>()

  // What the server sent of them meanwhile. The cursor moves past it, so it
  // doesn't come again when the object turns out to stay.
  type SetAside = RemovedEntry & { showAfterSync: boolean }
  const setAside = new Map<string, SetAside>()

  // Returns the copy to store in the scope, if that changed
  function putAside(object: PoolObject, scope: Scope): PoolObject | undefined {
    deletedMeanwhile.delete(object.id)
    const entry = setAside.get(object.id)
    if (entry) {
      const isNewInScope = !entry.scopes.includes(scope)
      const isLatest = supersedes(object, entry.object)
      if (isNewInScope) entry.scopes.push(scope)
      if (isLatest) entry.object = object
      if (isNewInScope || isLatest) {
        return entry.object
      } else {
        return undefined
      }
    } else {
      setAside.set(object.id, { object, scopes: [scope], showAfterSync: false })
      return object
    }
  }

  function takeAside(objectId: string): RemovedEntry | undefined {
    const entry = setAside.get(objectId)
    setAside.delete(objectId)
    return entry
  }

  function dropAsideIn(
    scope: Scope,
    objectIds: Iterable<string> = setAside.keys()
  ): void {
    for (const id of [...objectIds]) {
      const entry = setAside.get(id)
      if (entry) {
        entry.scopes = entry.scopes.filter((other) => other !== scope)
        if (entry.scopes.length === 0) setAside.delete(id)
      }
    }
  }

  // Shows what the server still has of objects whose deletion it processed,
  // which it kept. Only once their scope is caught up with that: before, an
  // object it deleted can still be set aside.
  function showSetAside(objectIds: string[]): void {
    for (const id of objectIds) {
      const entry = takeAside(id)
      if (entry) {
        for (const scope of entry.scopes) {
          importObjects([entry.object], { scope })
        }
      }
    }
  }

  // Leaves that to the next sync message, and returns the scopes to pull
  function showSetAsideAfterSync(objectIds: string[]): Scope[] {
    const scopes = new Set<Scope>()
    for (const id of objectIds) {
      const entry = setAside.get(id)
      if (entry) {
        entry.showAfterSync = true
        entry.scopes.forEach((scope) => scopes.add(scope))
      }
    }
    return [...scopes]
  }

  function showSyncedSetAside(scope: Scope): void {
    const synced = [...setAside].filter(
      ([, entry]) => entry.showAfterSync && entry.scopes.includes(scope)
    )
    showSetAside(synced.map(([id]) => id))
  }

  // Takes a deleted object out of view. Another copy than the one the user
  // deleted, such as from the cache, can be a later one of the server's.
  function hide(deleted: PoolObject): void {
    const { objectType, id } = deleted
    const current = getServer(objectType, id)
    if (current && current !== deleted && supersedes(current, deleted)) {
      for (const scope of forget(objectType, id)) {
        putAside(current, scope)
      }
      bumpVersion(objectType)
    } else if (current) {
      remove(objectType, id)
    }
  }

  function markPendingDestroy(objectIds: string[]): void {
    for (const id of objectIds) {
      pendingDestroyIds.add(id)
    }
  }

  function isPendingDestroy(objectId: string): boolean {
    return pendingDestroyIds.has(objectId)
  }

  function clearPendingDestroy(objectIds: string[]): void {
    for (const id of objectIds) {
      pendingDestroyIds.delete(id)
      deletedMeanwhile.delete(id)
    }
  }

  function wasDeletedMeanwhile(objectId: string): boolean {
    return deletedMeanwhile.has(objectId)
  }

  // Tracks which scopes each object currently belongs to. The pool is a
  // multi-scope union: clearing a scope removes that scope from every
  // object's set; the object itself is only removed when its set is empty.
  // This is how the user's own member row (delivered via both the personal
  // channel and a workspace channel) naturally survives a workspace switch.
  //
  // Keyed by object id alone — IDs are UUIDs and globally unique across
  // object types, so no type prefix is needed.
  const objectScopes = new Map<string, Set<Scope>>()

  // Reverse index: which object ids live in each scope. Lets clearScope and
  // replaceScope iterate just the affected scope's objects instead of
  // scanning the entire pool. Kept in sync with objectScopes via the
  // helpers below.
  const scopeToIds = new Map<Scope, Set<string>>()

  function addObjectScope(id: string, scope: Scope): void {
    let set = objectScopes.get(id)
    if (!set) {
      set = new Set()
      objectScopes.set(id, set)
    }
    set.add(scope)
    let idsInScope = scopeToIds.get(scope)
    if (!idsInScope) {
      idsInScope = new Set()
      scopeToIds.set(scope, idsInScope)
    }
    idsInScope.add(id)
  }

  function leaveScope(id: string, scope: Scope): void {
    const idsInScope = scopeToIds.get(scope)!
    idsInScope.delete(id)
    // Stryker disable next-line ConditionalExpression,CallExpression,EqualityOperator: memory only; an empty set reads as none
    if (idsInScope.size === 0) scopeToIds.delete(scope)
  }

  // Only for an object in other scopes too
  function removeObjectScope(id: string, scope: Scope): void {
    objectScopes.get(id)!.delete(scope)
    leaveScope(id, scope)
  }

  function dropObjectFromAllScopes(id: string): void {
    const set = objectScopes.get(id)
    if (!set) return
    for (const scope of set) {
      leaveScope(id, scope)
    }
    objectScopes.delete(id)
  }

  function scopesOf(id: string): Scope[] {
    const set = objectScopes.get(id)
    return set ? Array.from(set) : []
  }

  // Per-type version counters to limit reactivity invalidation scope
  const typeVersions = ref(new Map<ObjectType, number>())

  // Memoization cache for getAll: type → { typeVersion, transformVersion, result }
  // Bounded by the number of object types — no memory leak risk.
  const getAllCache = new Map<
    ObjectType,
    { typeVersion: number; transformVersion: number; result: unknown[] }
  >()

  function bumpVersion(...types: ObjectType[]): void {
    for (const type of new Set(types)) {
      typeVersions.value.set(type, (typeVersions.value.get(type) ?? 0) + 1)
    }
  }

  // Return the current version number for a specific type.
  // Reading this inside a computed establishes a scoped reactive dependency:
  // the computed will only re-evaluate when that type's data changes.
  // Use this when you need explicit reactivity without calling getAll/get.
  function getVersion(type: ObjectType): number {
    return typeVersions.value.get(type) ?? 0
  }

  // Derive the scope an object should be inserted into when no scope is
  // explicitly passed. Order:
  //   1. existing scopes of this object id — preserve current membership
  //      (so an update to a notification already in `personal` stays there)
  //   2. `obj.workspaceId` if present — fresh insert into the object's home
  //      workspace, resilient to a workspace switch mid-flight
  //   3. the active workspace — last resort for scope-less objects like
  //      dateRange / vote whose own row doesn't carry workspaceId
  // Throws if none of the above is available — better loud than misrouting.
  function deriveScope(obj: PoolObject): Scope {
    // The pool drops an object's scope set once it empties
    const existing = objectScopes.get(obj.id)
    if (existing) {
      return existing.values().next().value as Scope
    }
    const objWsId = (obj as { workspaceId?: string | null }).workspaceId
    if (objWsId) return Scope.workspace(objWsId)
    const wsId = useWorkspaceStore().currentWorkspaceId
    if (!wsId) {
      throw new Error(
        `objectPool: no scope could be derived for ${obj.objectType}:${obj.id} — pass opts.scope, set obj.workspaceId, or ensure a workspace is active`
      )
    }
    return Scope.workspace(wsId)
  }

  // Stores an object in place of the copy there was, and indexes its parents
  function put(typeMap: Map<string, PoolObject>, obj: PoolObject): void {
    const existing = typeMap.get(obj.id)
    if (existing) reverseIndexRemove(cascadeIndex, existing)
    reverseIndexAdd(cascadeIndex, obj)
    typeMap.set(obj.id, obj)
  }

  // Merge a batch of objects from a delivery channel into the pool. Each
  // object is tagged with a scope — if it's already in the pool from
  // another scope, the scope is added to its set without replacing the
  // object (newer-updatedAt still wins for the actual data).
  //
  // Pass `opts.scope` from sync paths (WebSocket envelope, REST snapshot)
  // where the delivery channel is the authoritative scope. Omit it from
  // optimistic-create paths in stores; the pool will derive a scope from
  // each object via `deriveScope`. Pass `opts.fromCache` from IDB
  // hydration paths — cache re-imports are not server confirmations and
  // must not clear temp marks.
  function importObjects(
    poolObjects: PoolObject[],
    opts?: { scope?: Scope; fromCache?: boolean }
  ): void {
    const explicitScope = opts?.scope
    // Group imported objects by their resolved scope so we can emit one
    // import change per scope (persistence layer routes per-scope buckets).
    const importedByScope = new Map<Scope, PoolObject[]>()
    const changedTypes = new Set<ObjectType>()
    function fileUnder(scope: Scope, obj: PoolObject): void {
      const bucket = importedByScope.get(scope) ?? []
      bucket.push(obj)
      importedByScope.set(scope, bucket)
    }
    for (const obj of poolObjects) {
      const typeMap = objects.value.get(obj.objectType)
      if (!typeMap) continue

      const scope = explicitScope ?? deriveScope(obj)
      if (pendingDestroyIds.has(obj.id)) {
        // Stored, as a restart must not lose it either
        const latest = putAside(obj, scope)
        if (latest) fileUnder(scope, latest)
        continue
      }
      const existing = typeMap.get(obj.id)
      // Pending updates are never cleared here: server state arriving says
      // nothing about whether it includes them, and comparing the phone's
      // clock with the server's was wrong both ways (SYNC-G-403). The
      // command queue clears them when their command is confirmed.

      // Server has confirmed this object — it's no longer an unconfirmed
      // temp object. Cache hydration re-imports (startup, workspace
      // switch-back) are not confirmations and keep the mark.
      const confirmsTemp = !opts?.fromCache && tempObjectIds.has(obj.id)
      if (confirmsTemp) {
        tempObjectIds.delete(obj.id)
      }

      const isNewInScope = !scopesOf(obj.id).includes(scope)
      addObjectScope(obj.id, scope)

      // Update pool object if newer, doesn't exist, or the incoming copy adds
      // permissions the existing same-version copy lacks (see
      // upgradesPermissions). `confirmsTemp` is the authoritative confirmation
      // of an optimistic create: the temp copy carried the browser clock in
      // updatedAt, which can run ahead of the server, so the confirmation must
      // replace it even when it looks older — the temp's data was never
      // authoritative, and dropping it is how the server's permissions land.
      if (
        !existing ||
        isNewer(obj.updatedAt, existing.updatedAt) ||
        upgradesPermissions(obj, existing) ||
        confirmsTemp
      ) {
        put(typeMap, obj)
        changedTypes.add(obj.objectType)
        fileUnder(scope, obj)
      } else if (isNewInScope) {
        changedTypes.add(obj.objectType)
        // Known through another scope, but not yet stored under this one
        fileUnder(scope, toRaw(existing))
      }
    }
    bumpVersion(...changedTypes)
    for (const [scope, objs] of importedByScope) {
      notifyChange({
        type: 'import',
        scope,
        objects: objs,
        fromCache: opts?.fromCache ?? false,
      })
    }
  }

  // Get an object by type and id, with pending updates merged
  function get<T extends ObjectType>(
    type: T,
    id: string
  ): ObjectTypeMap[T] | undefined {
    // Access per-type version to establish scoped reactivity dependency
    void typeVersions.value.get(type)

    const typeMap = objects.value.get(type)
    if (!typeMap) return undefined

    const server = typeMap.get(id) as ObjectTypeMap[T] | undefined
    if (!server) return undefined

    return shown(type, server)
  }

  // An object as the user sees it: the server's copy with the pending
  // changes replayed on it, in order
  function shown<T extends ObjectType>(
    type: T,
    server: ObjectTypeMap[T]
  ): ObjectTypeMap[T] {
    const pending = pendingUpdates.value.get(`${type}:${server.id}`)
    if (pending) {
      const merged = pending.reduce(
        (acc, update) => ({ ...acc, ...changesOf(update, acc) }),
        server
      )
      return applyTransform(type, merged)
    } else {
      return applyTransform(type, server)
    }
  }

  // Get raw server object without pending updates.
  // Returns a plain (non-reactive) object so it can be safely stored in IndexedDB.
  function getServer<T extends ObjectType>(
    type: T,
    id: string
  ): ObjectTypeMap[T] | undefined {
    const typeMap = objects.value.get(type)
    const obj = typeMap?.get(id)
    return obj ? (toRaw(obj) as ObjectTypeMap[T]) : undefined
  }

  // Get all objects of a type
  // Results are memoized by type version + transform version to avoid
  // materializing intermediate arrays and objects on every call.
  function getAll<T extends ObjectType>(type: T): ObjectTypeMap[T][] {
    // Access per-type version to establish scoped reactivity dependency
    const currentTypeVersion = typeVersions.value.get(type) ?? 0

    const cached = getAllCache.get(type)
    if (
      cached !== undefined &&
      cached.typeVersion === currentTypeVersion &&
      cached.transformVersion === transformVersion
    ) {
      return cached.result as ObjectTypeMap[T][]
    }

    const typeMap = objects.value.get(type)
    if (!typeMap) return []

    const result = Array.from(typeMap.values()).map((obj) =>
      shown(type, obj as ObjectTypeMap[T])
    )

    getAllCache.set(type, {
      typeVersion: currentTypeVersion,
      transformVersion,
      result,
    })

    return result
  }

  // Find a single object by a field value (e.g. member by userId)
  function findBy<T extends ObjectType>(
    type: T,
    field: string,
    value: unknown
  ): ObjectTypeMap[T] | undefined {
    return getAll(type).find(
      (obj) => (obj as unknown as Record<string, unknown>)[field] === value
    )
  }

  // Add a pending optimistic update
  function addPending<T extends ObjectType>(
    objectType: T,
    objectId: string,
    changes: Partial<ObjectTypeMap[T]>,
    intent?: IntentRef,
    // Given when the caller links the id to a command before applying it
    pendingId: string = generatePendingId()
  ): string {
    const pendingKey = `${objectType}:${objectId}`

    const update: PendingUpdate<T> = {
      id: pendingId,
      objectType,
      objectId,
      changes,
      ...(intent ? { intent } : {}),
    }

    const existing = pendingUpdates.value.get(pendingKey) || []
    pendingUpdates.value.set(pendingKey, [...existing, update as PendingUpdate])
    pendingIdToKey.set(pendingId, pendingKey)
    bumpVersion(objectType)

    return pendingId
  }

  // An id for a pending update that isn't applied yet
  function newPendingId(): string {
    return generatePendingId()
  }

  // Remove a specific pending update (for rollback)
  function removePending(pendingId: string): void {
    const key = pendingIdToKey.get(pendingId)
    if (!key) return

    pendingIdToKey.delete(pendingId)

    const updates = pendingUpdates.value.get(key)!
    const filtered = updates.filter((u) => u.id !== pendingId)
    if (filtered.length === 0) {
      pendingUpdates.value.delete(key)
    } else {
      pendingUpdates.value.set(key, filtered)
    }

    bumpVersion(key.split(':')[0] as ObjectType)
  }

  // How often a confirmed change left the object showing the server's
  // value instead of the one the user saw, for diagnostics (SYNC-G-806)
  const corrections = ref(0)

  // The command behind an overlay was confirmed, so the server's state
  // includes it: drop the overlay, and count a correction when that changes
  // what the user sees (a later overlay of the same field hides it)
  function confirmPending(pendingId: string): void {
    const key = pendingIdToKey.get(pendingId)
    if (!key) return

    const separator = key.indexOf(':')
    const type = key.slice(0, separator) as ObjectType
    const id = key.slice(separator + 1)
    const before = JSON.stringify(get(type, id))
    removePending(pendingId)
    if (JSON.stringify(get(type, id)) !== before) {
      corrections.value++
    }
  }

  // The server's copies of a scope's objects, without local changes or
  // unconfirmed creates: what a checksum of the scope should match
  function serverObjectsIn(scope: Scope): PoolObject[] {
    const ids = scopeToIds.get(scope)
    const found: PoolObject[] = []
    if (!ids) return found
    for (const typeMap of objects.value.values()) {
      for (const [id, object] of typeMap) {
        if (ids.has(id) && !tempObjectIds.has(id)) found.push(object)
      }
    }
    return found
  }

  // Local changes the server hasn't confirmed yet, which make local
  // server state differ from the server's on purpose
  function hasUnconfirmedWork(): boolean {
    return (
      pendingUpdates.value.size > 0 ||
      tempObjectIds.size > 0 ||
      pendingDestroyIds.size > 0 ||
      setAside.size > 0
    )
  }

  // An optimistic create the server hasn't confirmed yet
  function isTemp(objectId: string): boolean {
    return tempObjectIds.has(objectId)
  }

  function isKnownType(objectType: string): boolean {
    return objects.value.has(objectType as ObjectType)
  }

  // Drops every pending update not in `keep` (see commandQueue.initialize)
  function retainPending(keep: Set<string>): void {
    for (const pendingId of [...pendingIdToKey.keys()]) {
      if (!keep.has(pendingId)) {
        removePending(pendingId)
      }
    }
  }

  function hasPendingUpdate(pendingId: string): boolean {
    return pendingIdToKey.has(pendingId)
  }

  // Check if an object has pending updates
  function hasPending(objectType: ObjectType, objectId: string): boolean {
    // A key is removed with its last update
    return pendingUpdates.value.has(`${objectType}:${objectId}`)
  }

  // Set an object directly. Scope resolution mirrors `importObjects`:
  // opts.scope from sync paths overrides; otherwise the pool keeps the
  // object in whatever scopes it already lives in (so marking a personal-
  // scope notification read doesn't move it), and falls back to deriving a
  // fresh scope from `obj.workspaceId` or the active workspace.
  //
  // Pass `isTemp: true` when the object is an optimistic placeholder for a
  // create command still in the queue. This records the ID in tempObjectIds
  // so replaceScope() can preserve the object during a full sync.
  //
  // Do NOT pass isTemp for rollback restores — those are server-confirmed
  // objects being put back after a failed delete and must not be preserved
  // beyond the next authoritative full sync. Rollback callers should use
  // `restore(removedEntries)` rather than calling `set` per scope.
  function set<T extends ObjectType>(
    object: ObjectTypeMap[T],
    opts?: { scope?: Scope; isTemp?: boolean }
  ): void {
    const typeMap = objects.value.get(object.objectType)
    if (!typeMap) return
    put(typeMap, object)
    if (opts?.isTemp) tempObjectIds.set(object.id, null)

    // Resolve target scopes: explicit beats existing beats derivation.
    let scopes: Scope[]
    if (opts?.scope) {
      addObjectScope(object.id, opts.scope)
      scopes = [opts.scope]
    } else {
      // An object's scope set is removed with its last scope
      const existingScopes = objectScopes.get(object.id)
      if (existingScopes) {
        scopes = Array.from(existingScopes)
      } else {
        const derived = deriveScope(object)
        addObjectScope(object.id, derived)
        scopes = [derived]
      }
    }

    bumpVersion(object.objectType)
    // Emit one event per scope so persistence routes to every IDB bucket
    // the object belongs to. For the common single-scope case this is just
    // one event; for a multi-scope object (own member row) an update fans
    // out to both buckets without callers having to loop.
    for (const scope of scopes) {
      notifyChange({ type: 'set', scope, object })
    }
  }

  // Mark an object id as an unconfirmed optimistic create so replaceScope
  // preserves it. The mark is in memory only, so the queue sets it again for
  // what the cache brings back.
  function markTemp(objectId: string, mutationId: number | null = null): void {
    tempObjectIds.set(objectId, mutationId)
  }

  // Records the mutation number its create was sent with
  function markTempSent(objectId: string, mutationId: number): void {
    if (tempObjectIds.has(objectId)) {
      tempObjectIds.set(objectId, mutationId)
    }
  }

  // Once a whole load of `scope` including this client's mutations up to
  // `confirmedUpTo` has applied, a create among them that it didn't confirm
  // was deleted since (SYNC-G-304)
  function forgetProcessedCreates(scope: Scope, confirmedUpTo: number): void {
    const inScope = new Set(idsIn(scope))
    for (const [objectId, mutationId] of [...tempObjectIds]) {
      const object = findAnywhere(objectId)
      if (
        object &&
        inScope.has(objectId) &&
        mutationId !== null &&
        mutationId <= confirmedUpTo
      ) {
        forget(object.objectType, objectId)
        bumpVersion(object.objectType)
      }
    }
  }

  // Restore a batch of previously-removed entries to the pool. Each entry
  // re-enters every scope it came from (carried on RemovedEntry), so a
  // rollback for a multi-scope object restores it to every channel it
  // was on. Pool persistence is updated once per (entry, scope) pair.
  //
  // Entries can be stale: a queued delete's snapshot may be rolled back
  // hours later (or after a restart), by which time the server may have
  // re-delivered a newer copy, or set one aside. Same-or-newer copies win.
  function restore(entries: RemovedEntry[]): void {
    for (const removed of entries) {
      const entry = latestOf(removed)
      const existing = objects.value
        .get(entry.object.objectType)!
        .get(entry.object.id)
      if (existing && !isNewer(entry.object.updatedAt, existing.updatedAt)) {
        continue
      }
      const scopes =
        entry.scopes.length > 0 ? entry.scopes : [deriveScope(entry.object)]
      for (const scope of scopes) {
        set(entry.object, { scope })
      }
    }
  }

  function latestOf(removed: RemovedEntry): RemovedEntry {
    const aside = takeAside(removed.object.id)
    if (aside && !isNewer(removed.object.updatedAt, aside.object.updatedAt)) {
      return {
        object: aside.object,
        scopes: [...new Set([...removed.scopes, ...aside.scopes])],
      }
    } else {
      return removed
    }
  }

  // Takes one object out of the pool with its scopes, pending changes and
  // temp mark, and returns the scopes it was in
  function forget(objectType: ObjectType, objectId: string): Scope[] {
    const scopes = scopesOf(objectId)
    const typeMap = objects.value.get(objectType)
    const existing = typeMap?.get(objectId)
    if (existing) {
      reverseIndexRemove(cascadeIndex, existing)
      typeMap!.delete(objectId)
    }
    dropObjectFromAllScopes(objectId)
    clearPendingFor(objectType, objectId)
    tempObjectIds.delete(objectId)
    return scopes
  }

  // Remove an object from the pool across all scopes it belonged to.
  // The emitted change carries those scopes so persistence can clean up
  // every IDB bucket the object lived in.
  function remove(objectType: ObjectType, objectId: string): void {
    const scopes = new Set(forget(objectType, objectId))
    takeAside(objectId)?.scopes.forEach((scope) => scopes.add(scope))
    bumpVersion(objectType)
    notifyChange({
      type: 'remove',
      objectType,
      id: objectId,
      scopes: [...scopes],
    })
  }

  // Out of the cache too, for an object whose workspace isn't in memory
  function removeCached(
    objectType: ObjectType,
    id: string,
    scopes: Scope[]
  ): void {
    notifyChange({ type: 'remove', objectType, id, scopes })
  }

  // What cascadeRemove would remove, leaving the pool as it is
  function cascadeOf(objectType: ObjectType, objectId: string): RemovedEntry[] {
    const found: RemovedEntry[] = []

    function collect(type: ObjectType, id: string): void {
      const obj = objects.value.get(type)!.get(id)
      if (obj) {
        // Unwrapped, since the queue stores the entries in IndexedDB, which
        // can't clone a reactive proxy
        found.push({ object: toRaw(obj), scopes: scopesOf(id) })
      }
      for (const rule of CASCADE_RULES[type] ?? []) {
        const childIds = reverseIndexChildren(
          cascadeIndex,
          rule.childType,
          rule.foreignKey,
          id
        )
        for (const childId of childIds) {
          collect(rule.childType, childId)
        }
      }
    }

    collect(objectType, objectId)
    return found
  }

  // Removes an object and all its children
  function cascadeRemove(objectType: ObjectType, objectId: string): void {
    if (!isKnownType(objectType)) {
      // Dropping such a deletion silently is how snake_case sync tombstones
      // went unnoticed.
      // Stryker disable next-line CallExpression,StringLiteral: logging only
      console.warn(`[pool] dropping deletion for unknown type "${objectType}"`)
      return
    }

    const removed = cascadeOf(objectType, objectId)
    for (const { object } of removed) {
      forget(object.objectType, object.id)
    }
    if (pendingDestroyIds.has(objectId)) deletedMeanwhile.add(objectId)
    const aside = takeAside(objectId)
    if (aside) removed.push(aside)
    bumpVersion(...removed.map(({ object }) => object.objectType))
    for (const { object, scopes } of removed) {
      notifyChange({
        type: 'remove',
        objectType: object.objectType,
        id: object.id,
        scopes,
      })
    }
  }

  // Remove `scope` from every object that carries it. Objects that also
  // belong to another scope stay in the pool with their remaining scope
  // set; objects whose only scope was this one are dropped. Used during a
  // workspace switch: clearing `workspace:<previous>` keeps personally-
  // scoped data (the workspace selector, own memberships, notifications)
  // in place because those objects also live in `personal`.
  function clearScope(scope: Scope): void {
    dropScope(scope)
    // What waits stays set aside: taking the deletion back can happen in
    // another workspace too
    const answered = [...setAside.keys()].filter(
      (id) => !pendingDestroyIds.has(id)
    )
    dropAsideIn(scope, answered)
    notifyChange({ type: 'clearScope', scope })
  }

  function forgetScope(scope: Scope): void {
    dropScope(scope)
    dropAsideIn(scope)
    notifyChange({ type: 'forgetScope', scope })
  }

  function dropScope(scope: Scope): void {
    const changedTypes = new Set<ObjectType>()
    for (const id of idsIn(scope)) {
      const dropped = leaveOrDrop(id, scope)
      if (dropped) {
        tempObjectIds.delete(id)
        changedTypes.add(dropped)
        clearPendingFor(dropped, id)
      }
    }
    bumpVersion(...changedTypes)
  }

  // A copy, since leaving a scope changes its set
  function idsIn(scope: Scope): string[] {
    return Array.from(scopeToIds.get(scope) ?? [])
  }

  // Takes an object out of one scope, and out of the pool when that was
  // its last. Returns the type of an object it took out of the pool.
  function leaveOrDrop(id: string, scope: Scope): ObjectType | undefined {
    if (objectScopes.get(id)!.size > 1) {
      removeObjectScope(id, scope)
      return undefined
    }
    dropObjectFromAllScopes(id)
    // Only objects in the pool are filed under a scope
    const existing = findAnywhere(id)!
    reverseIndexRemove(cascadeIndex, existing)
    objects.value.get(existing.objectType)!.delete(id)
    return existing.objectType
  }

  function findAnywhere(id: string): PoolObject | undefined {
    for (const typeMap of objects.value.values()) {
      const found = typeMap.get(id)
      if (found) return found
    }
    return undefined
  }

  function clearPendingFor(type: ObjectType, id: string): void {
    const key = `${type}:${id}`
    const updates = pendingUpdates.value.get(key)
    if (!updates) return
    for (const u of updates) pendingIdToKey.delete(u.id)
    pendingUpdates.value.delete(key)
  }

  // Replace one scope's objects with the server's authoritative set.
  // Preserves the pending updates of objects that come back, and temp
  // objects in this scope that aren't yet in the server payload (their
  // create commands are still queued).
  //
  // All in one synchronous step, however large: the app must never see part
  // of a reset (SYNC-G-307, SYNC-G-311), as of a merge.
  function replaceScope(scope: Scope, poolObjects: PoolObject[]): void {
    const serverIds = new Set<string>()
    for (const obj of poolObjects) {
      serverIds.add(obj.id)
    }

    // Pending updates stay, as they do for any server state (see
    // importObjects): only their command's confirmation ends them. The
    // phone's clock says nothing about whether the server copy includes
    // them (SYNC-P-7, SYNC-G-403).

    // Snapshot temp objects in this scope that aren't in the server payload —
    // their create commands are still queued and the object must survive.
    // Temp objects confirmed by the server drop their temp flag.
    for (const id of serverIds) {
      tempObjectIds.delete(id)
    }
    const idsInScope = new Set(idsIn(scope))
    const tempIdsToPreserve = [...tempObjectIds.keys()].filter((id) =>
      idsInScope.has(id)
    )
    const tempObjectsToPreserve = tempIdsToPreserve.map((id) =>
      findAnywhere(id)!
    )
    const returningIds = new Set([...serverIds, ...tempIdsToPreserve])

    // Remove `scope` from every object that carries it. Multi-scope objects
    // (e.g. own member row in both `personal` and `workspace:A`) stay; only
    // scope-only objects are dropped from the pool entirely. When an object
    // is dropped, drop any pending updates keyed to it too — otherwise they
    // would linger orphaned in pendingUpdates with no server object to
    // overlay, and resurrect if the same id reappeared.
    const changedTypes = new Set<ObjectType>()
    for (const id of idsIn(scope)) {
      const dropped = leaveOrDrop(id, scope)
      // Stryker disable next-line ConditionalExpression: a kept object has no type to bump or overlay to drop
      if (dropped) {
        changedTypes.add(dropped)
        // Only drop pending overlays for objects that aren't coming back
        // in this replace: server objects and preserved temps are
        // re-inserted below and keep theirs.
        if (!returningIds.has(id)) clearPendingFor(dropped, id)
      }
    }

    // All objects to insert: server data (under `scope`) + preserved temps
    // (re-tagged with `scope` since they were already in this scope).
    const allObjects: PoolObject[] = [...poolObjects, ...tempObjectsToPreserve]

    // Multi-scope objects survive the clear above. Newer updatedAt wins, as
    // in importObjects, and so does a same-version copy with permissions:
    // a reset carries the user's permissions as they are now, which a
    // change of role alters without touching the object (SYNC-G-702).
    // Scope membership is recorded either way: the object is in this scope
    // per the server.
    function insertFromPayload(obj: PoolObject): void {
      const typeMap = objects.value.get(obj.objectType)
      if (!typeMap) return
      if (pendingDestroyIds.has(obj.id)) {
        putAside(obj, scope)
      } else {
        insertVisible(typeMap, obj)
      }
    }

    function insertVisible(
      typeMap: Map<string, PoolObject>,
      obj: PoolObject
    ): void {
      const existing = typeMap.get(obj.id)
      if (!existing || supersedes(obj, existing)) {
        put(typeMap, obj)
        changedTypes.add(obj.objectType)
      }
      addObjectScope(obj.id, scope)
    }

    dropAsideIn(scope)
    for (const obj of allObjects) {
      insertFromPayload(obj)
    }
    bumpVersion(...changedTypes)
    notifyChange({ type: 'replaceScope', scope, objects: poolObjects })
  }

  /**
   * Single entry point for "the server sent us a batch of changes for this
   * scope, merge them into the pool." Dispatches to replaceScope for full
   * syncs and importObjects + cascadeRemove for incremental merges.
   */
  function applyUpdate(scope: Scope, update: PoolUpdate): void {
    if (update.kind === 'replace') {
      replaceScope(scope, update.objects)
      return
    }
    if (update.objects?.length) {
      importObjects(update.objects, { scope })
    }
    if (update.deleted?.length) {
      for (const ref of update.deleted) {
        cascadeRemove(ref.objectType, ref.id)
      }
    }
  }

  // Restore pending updates from cache (used on startup)
  function restorePendingUpdates(cached: Map<string, PendingUpdate[]>): void {
    const restoredTypes = new Set<ObjectType>()
    for (const [key, updates] of cached) {
      pendingUpdates.value.set(key, updates)
      for (const u of updates) pendingIdToKey.set(u.id, key)
      restoredTypes.add(key.split(':')[0] as ObjectType)
    }
    bumpVersion(...restoredTypes)
  }

  // Reset the store
  function $reset(): void {
    objects.value = createEmptyStorage()
    pendingUpdates.value = new Map()
    pendingIdToKey.clear()
    tempObjectIds.clear()
    objectScopes.clear()
    scopeToIds.clear()
    pendingDestroyIds.clear()
    setAside.clear()
    deletedMeanwhile.clear()
    corrections.value = 0
    for (const parentMap of cascadeIndex.values()) {
      parentMap.clear()
    }
    bumpVersion(...OBJECT_TYPES)
  }

  return {
    // State
    objects,
    pendingUpdates,
    typeVersions,
    corrections,

    // Methods
    getVersion,
    importObjects,
    get,
    getServer,
    getAll,
    findBy,
    addPending,
    newPendingId,
    removePending,
    confirmPending,
    retainPending,
    isKnownType,
    isTemp,
    serverObjectsIn,
    hasUnconfirmedWork,
    hasPending,
    hasPendingUpdate,
    set,
    markTemp,
    markTempSent,
    forgetProcessedCreates,
    markPendingDestroy,
    clearPendingDestroy,
    isPendingDestroy,
    wasDeletedMeanwhile,
    hide,
    showSetAside,
    showSetAsideAfterSync,
    showSyncedSetAside,
    dropAsideIn,
    restore,
    remove,
    cascadeOf,
    cascadeRemove,
    removeCached,
    replaceScope,
    clearScope,
    forgetScope,
    applyUpdate,
    restorePendingUpdates,
    setReadTransform,
    scopesOf,
    deriveScope,
    $reset,
  }
})
