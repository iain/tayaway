import { openDB, type IDBPDatabase } from 'idb'
import type { PoolObject, ObjectType, PendingUpdate } from '@/types/pool'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'

interface StoredObject {
  key: string
  scope: Scope
  objectType: ObjectType
  id: string
  data: PoolObject
}

interface StoredPendingEntry {
  key: string
  updates: PendingUpdate[]
}

interface MetaEntry {
  key: string
  syncedAt?: string
  cacheVersion?: number
  // Pull cursor (protocol 3) and the server scope it belongs to
  cursor?: string
  serverScope?: string
}

export interface StoredCursor {
  serverScope: string
  cursor: string
}

interface PoolCacheDB {
  objects: {
    key: string
    value: StoredObject
    indexes: { scope: string; scopeAndType: [string, ObjectType] }
  }
  meta: {
    key: string
    value: MetaEntry
  }
  pendingUpdates: {
    key: string
    value: StoredPendingEntry
  }
}

// Bump this when the sync protocol changes to invalidate stale caches.
// Bumped to 11 when the cache became multi-workspace; old caches lack the
// scope field and must be wiped on upgrade.
// Bumped to 12 when chores gained a `time` field; old cached chores lack it.
// Bumped to 13 when events and workspaces gained a `timezone` field.
// Bumped to 14 when rsvps gained an `attendance` day-set field.
// Bumped to 15 when attendance entries gained per-day `{date, plusOnes}` guests.
// Bumped to 16 when per-scope `fullSyncedAt` meta was added for the
// reconciliation cadence (wipe → one full sync that records it).
// Bumped to 17 to purge pools poisoned by partial-sync tombstones that
// shipped snake_case objectTypes: the client dropped those deletions, and
// the tombstones are now behind every cursor, so only a wipe → full sync
// removes the zombie rows.
// Bumped to 18 when `attendance` and `guest` pool types replaced the rsvp
// write path (doc/attendances.md phase 4); old caches lack both types and
// events lack attendanceIds.
// Bumped to 19 when rsvps were retired (doc/attendances.md phase 7): purges
// cached rsvp objects, which no longer exist as a pool type.
// Bumped to 20 when choreAssignments gained attendanceId (doc/attendances.md
// phase 8); cached rows lack the field the roster is now keyed on.
// Bumped to 21 when workspace admins and owners gained the poll permissions
// (#624). Permissions are viewer-derived but ride on the row and are keyed by
// its updatedAt, so widening a policy leaves every cached copy of an untouched
// row saying "no" — a partial sync never re-sends it, and the merge would drop
// it anyway. Only a wipe → full sync re-reads them.
// Bumped to 22 for Sync Engine v2: per-scope pull cursors in meta, and
// pending updates that may carry an intent. A wipe means one full pull.
// Bumped to 23 when workspaces gained `features`; cached rows lack it.
// Bumped to 24 when task items gained `due` and `showWithoutTime`.
// Bumped to 25 when task alerts (taskAlert) joined the personal scope.
// Bumped to 26 when task items gained `assigneeUserId` and `completedByUserId`.
// Bumped to 27 when task items gained `recurrenceRules` and `repeatFrom`.
// Bumped to 28 when task items gained `description`, their note.
const CACHE_VERSION = 28

const CACHE_VERSION_META_KEY = 'cacheVersion'
const SYNCED_AT_META_PREFIX = 'syncedAt:'
// Last *full* sync per scope — the reconciliation cadence only trusts the
// partial-sync cursor while this is fresh.
const FULL_SYNCED_AT_META_PREFIX = 'fullSyncedAt:'
const CURSOR_META_PREFIX = 'cursor:'

let dbPromise: Promise<IDBPDatabase<PoolCacheDB>> | null = null

function getDb(): Promise<IDBPDatabase<PoolCacheDB>> {
  if (!dbPromise) {
    dbPromise = openDB<PoolCacheDB>(STORAGE_NAMES.poolDb, 4, {
      upgrade(db, oldVersion, _newVersion, tx) {
        if (oldVersion < 1) {
          db.createObjectStore('objects', { keyPath: 'key' })
          db.createObjectStore('meta', { keyPath: 'key' })
        }
        if (oldVersion < 2) {
          db.createObjectStore('pendingUpdates', { keyPath: 'key' })
        }
        const objectsStore = tx.objectStore('objects')
        if (oldVersion < 3) {
          // Multi-workspace cache: old entries lack `scope` and use a
          // non-scoped key format. Wipe them and create the new index.
          void objectsStore.clear()
          objectsStore.createIndex('scope', 'scope')
          void tx.objectStore('meta').clear()
          void tx.objectStore('pendingUpdates').clear()
        }
        // Versions 1-3 had a standalone `objectType` index. Hydration loads
        // one (scope, objectType) bucket at a time; that index would force
        // a full-scope scan plus filter. The compound index makes each
        // load a single tight seek.
        if (oldVersion >= 1) {
          objectsStore.deleteIndex('objectType')
        }
        objectsStore.createIndex('scopeAndType', ['scope', 'objectType'])
      },
    })
  }
  return dbPromise
}

function toKey(scope: Scope, objectType: string, id: string): string {
  return `${scope}::${objectType}:${id}`
}

export type ObjectWrite =
  | { kind: 'put'; scope: Scope; object: PoolObject }
  | { kind: 'delete'; scope: Scope; objectType: string; id: string }

function stored(scope: Scope, object: PoolObject): StoredObject {
  return {
    key: toKey(scope, object.objectType, object.id),
    scope,
    objectType: object.objectType,
    id: object.id,
    data: object,
  }
}

// In order, in one transaction: an object removed and brought back before
// a flush must end up stored
export async function writeObjects(writes: ObjectWrite[]): Promise<void> {
  const db = await getDb()
  const tx = db.transaction('objects', 'readwrite')
  for (const write of writes) {
    if (write.kind === 'put') {
      void tx.store.put(stored(write.scope, write.object))
    } else {
      void tx.store.delete(toKey(write.scope, write.objectType, write.id))
    }
  }
  await tx.done
}

export async function savePendingUpdates(
  entries: Map<string, PendingUpdate[]>
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction('pendingUpdates', 'readwrite')
  void tx.store.clear()
  for (const [key, updates] of entries) {
    void tx.store.put({ key, updates })
  }
  await tx.done
}

/**
 * Replace one scope's objects atomically. Other scopes (other workspaces,
 * personal data) are left alone so a workspace full-sync doesn't wipe the
 * caches we want to keep hot.
 */
export async function replaceScope(
  scope: Scope,
  objects: PoolObject[],
  syncedAt?: string,
  fullSyncedAt?: string,
  pullCursor?: StoredCursor
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')

  const objectStore = tx.objectStore('objects')
  const scopeIndex = objectStore.index('scope')
  let cursor = await scopeIndex.openCursor(IDBKeyRange.only(scope))
  while (cursor) {
    void cursor.delete()
    cursor = await cursor.continue()
  }

  for (const obj of objects) {
    void objectStore.put(stored(scope, obj))
  }

  void tx.objectStore('meta').put({
    key: CACHE_VERSION_META_KEY,
    cacheVersion: CACHE_VERSION,
  })
  if (syncedAt) {
    void tx.objectStore('meta').put({
      key: `${SYNCED_AT_META_PREFIX}${scope}`,
      syncedAt,
    })
  }
  if (fullSyncedAt) {
    void tx.objectStore('meta').put({
      key: `${FULL_SYNCED_AT_META_PREFIX}${scope}`,
      syncedAt: fullSyncedAt,
    })
  }
  // A replace without a cursor (a first load's first part) leaves none: an
  // older one no longer describes what is stored
  // Stryker disable next-line ConditionalExpression: a cursor row without a cursor reads as none
  if (pullCursor) {
    void tx.objectStore('meta').put({
      key: `${CURSOR_META_PREFIX}${scope}`,
      ...pullCursor,
    })
  } else {
    void tx.objectStore('meta').delete(`${CURSOR_META_PREFIX}${scope}`)
  }
  await tx.done
}

export async function clearScope(scope: Scope): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  const scopeIndex = tx.objectStore('objects').index('scope')
  let cursor = await scopeIndex.openCursor(IDBKeyRange.only(scope))
  while (cursor) {
    void cursor.delete()
    cursor = await cursor.continue()
  }
  void tx.objectStore('meta').delete(`${SYNCED_AT_META_PREFIX}${scope}`)
  void tx.objectStore('meta').delete(`${FULL_SYNCED_AT_META_PREFIX}${scope}`)
  void tx.objectStore('meta').delete(`${CURSOR_META_PREFIX}${scope}`)
  await tx.done
}

/**
 * Read only the lightweight metadata record from the cache.
 * Returns the cache version and a per-scope syncedAt map (so a partial sync
 * per workspace can use its own cursor). The active workspace lives in
 * localStorage; IDB doesn't track it. The map's keys are best-effort parsed
 * into Scope — meta records persist across schema changes and the parser
 * skips anything it doesn't recognise.
 */
export async function loadMeta(): Promise<{
  cacheVersion: number | null
  syncedAt: Map<Scope, string>
  fullSyncedAt: Map<Scope, string>
  cursors: Map<Scope, StoredCursor>
}> {
  const db = await getDb()
  const tx = db.transaction('meta', 'readonly')
  const all = await tx.store.getAll()
  let cacheVersion: number | null = null
  const syncedAt = new Map<Scope, string>()
  const fullSyncedAt = new Map<Scope, string>()
  const cursors = new Map<Scope, StoredCursor>()
  for (const entry of all) {
    if (entry.key === CACHE_VERSION_META_KEY) {
      cacheVersion = entry.cacheVersion ?? null
    } else if (
      entry.key.startsWith(CURSOR_META_PREFIX) &&
      entry.cursor &&
      entry.serverScope
    ) {
      const scope = Scope.parse(entry.key.slice(CURSOR_META_PREFIX.length))
      if (scope) {
        cursors.set(scope, {
          serverScope: entry.serverScope,
          cursor: entry.cursor,
        })
      }
    } else if (
      entry.key.startsWith(FULL_SYNCED_AT_META_PREFIX) &&
      entry.syncedAt
    ) {
      const scope = Scope.parse(
        entry.key.slice(FULL_SYNCED_AT_META_PREFIX.length)
      )
      if (scope) fullSyncedAt.set(scope, entry.syncedAt)
    } else if (entry.key.startsWith(SYNCED_AT_META_PREFIX) && entry.syncedAt) {
      const scope = Scope.parse(entry.key.slice(SYNCED_AT_META_PREFIX.length))
      if (scope) syncedAt.set(scope, entry.syncedAt)
    }
  }
  return { cacheVersion, syncedAt, fullSyncedAt, cursors }
}

/**
 * Read all cached objects of a single object type from a single scope.
 * Callers should yield to the event loop between successive type loads so the
 * browser can paint frames while the cache is being restored progressively.
 */
export async function loadObjectsByType(
  scope: Scope,
  objectType: ObjectType
): Promise<PoolObject[]> {
  const db = await getDb()
  const tx = db.transaction('objects', 'readonly')
  const stored = await tx.store
    .index('scopeAndType')
    .getAll(IDBKeyRange.only([scope, objectType]))
  return stored.map((s) => s.data)
}

/**
 * Read all pending updates from the cache.
 */
export async function loadPendingUpdatesFromDb(): Promise<
  Map<string, PendingUpdate[]>
> {
  const db = await getDb()
  const stored = await db.getAll('pendingUpdates')
  const map = new Map<string, PendingUpdate[]>()
  for (const entry of stored) {
    map.set(entry.key, entry.updates)
  }
  return map
}

export { CACHE_VERSION }

export async function saveSyncedAt(
  scope: Scope,
  syncedAt: string
): Promise<void> {
  const db = await getDb()
  await db.put('meta', {
    key: `${SYNCED_AT_META_PREFIX}${scope}`,
    syncedAt,
  })
}

export async function saveCursor(
  scope: Scope,
  serverScope: string,
  cursor: string
): Promise<void> {
  const db = await getDb()
  await db.put('meta', {
    key: `${CURSOR_META_PREFIX}${scope}`,
    serverScope,
    cursor,
  })
}

// Server data and cursors only; pending overlays stay with the queue they
// belong to (repair, SYNC-G-804). The cache version stays: without it the
// next start would wipe the overlays too.
export async function clearServerData(): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  void tx.objectStore('objects').clear()
  void tx.objectStore('meta').clear()
  void tx.objectStore('meta').put({
    key: CACHE_VERSION_META_KEY,
    cacheVersion: CACHE_VERSION,
  })
  await tx.done
}

export async function clearAll(): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta', 'pendingUpdates'], 'readwrite')
  void tx.objectStore('objects').clear()
  void tx.objectStore('meta').clear()
  void tx.objectStore('pendingUpdates').clear()
  await tx.done
}
