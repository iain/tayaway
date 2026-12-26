import {
  deleteDB,
  openDB,
  type IDBPDatabase,
  type IDBPTransaction,
  type StoreNames,
} from 'idb'
import type { PoolObject, ObjectType, PendingUpdate } from '@/types/pool'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import { noteCacheClosed, whenClosed } from '@/api/storageClosed'
import { isNewer } from '@/utils/timestamps'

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
  cursor?: string | null
  serverScope?: string
}

// Stored with a whole copy of the scope, not with a first part of it
export interface StoredCursor {
  serverScope: string
  // null when the copy can't be brought up to date, and has to load again
  cursor: string | null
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
// Bumped to 29 when the `fullSyncedAt` meta was dropped.
// Bumped to 30 when rows known through another scope came to be stored under
// each scope they arrive in; older caches can lack them.
// Bumped to 31 when the cache came to notice that it closed; its shape is
// the same.
// Bumped to 32 when a cache that can't be opened came to be replaced; its
// shape is the same.
// Bumped to 33 when an older cache came to be emptied while it opens; its
// shape is the same.
const CACHE_VERSION = 33

const CACHE_VERSION_META_KEY = 'cacheVersion'
const SYNCED_AT_META_PREFIX = 'syncedAt:'
const CURSOR_META_PREFIX = 'cursor:'

let dbPromise: Promise<IDBPDatabase<PoolCacheDB>> | null = null

function getDb(): Promise<IDBPDatabase<PoolCacheDB>> {
  if (!dbPromise) {
    dbPromise = openOrReplaceCache()
    dbPromise.catch(noteCacheClosed)
  }
  return dbPromise
}

// A cache can fail to open just once, so the user is asked to reload first.
// When that doesn't help, it is damaged, or from a newer build than this one,
// and would stay so. Everything in it is also at the server or in the command
// queue. Remembered per tab, as another one can fail at the same moment.
async function openOrReplaceCache(): Promise<IDBPDatabase<PoolCacheDB>> {
  let cache: IDBPDatabase<PoolCacheDB>
  try {
    cache = await openCurrentCache()
  } catch (error) {
    if (sessionStorage.getItem(STORAGE_NAMES.cacheFailedKey) === null) {
      sessionStorage.setItem(STORAGE_NAMES.cacheFailedKey, 'true')
      throw error
    } else {
      console.warn("Starting a new cache, as the old one can't open:", error)
      await deleteCache()
      cache = await openCurrentCache()
    }
  }
  sessionStorage.removeItem(STORAGE_NAMES.cacheFailedKey)
  return cache
}

function deleteCache(): Promise<void> {
  return new Promise((resolve, reject) => {
    // Else it would wait for as long as a tab that doesn't let go has it open
    const blocked = () => reject(new Error('Another tab uses the cache'))
    deleteDB(STORAGE_NAMES.poolDb, { blocked }).then(resolve, reject)
  })
}

async function openCurrentCache(): Promise<IDBPDatabase<PoolCacheDB>> {
  const cache = await openCache()
  await emptyOlderVersion(cache)
  return cache
}

// Before anything can use it, and in one transaction, as another tab can be
// storing the server's data already
async function emptyOlderVersion(
  cache: IDBPDatabase<PoolCacheDB>
): Promise<void> {
  const tx = cache.transaction(
    ['objects', 'meta', 'pendingUpdates'],
    'readwrite'
  )
  const reading = tx.objectStore('meta').get(CACHE_VERSION_META_KEY)
  const emptying = reading.then((version) => {
    if (version?.cacheVersion !== CACHE_VERSION) {
      emptyStores(tx)
    }
  })
  const results = await Promise.allSettled([emptying, tx.done])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    // Else a new cache can't replace it. Only once the transaction ended, as
    // the connection stays open until then.
    cache.close()
    throw failed.reason
  }
}

function emptyStores(
  tx: IDBPTransaction<PoolCacheDB, StoreNames<PoolCacheDB>[], 'readwrite'>
): void {
  void tx.objectStore('objects').clear()
  void tx.objectStore('meta').clear()
  void tx.objectStore('pendingUpdates').clear()
}

function openCache(): Promise<IDBPDatabase<PoolCacheDB>> {
  return openDB<PoolCacheDB>(STORAGE_NAMES.poolDb, 4, {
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
        // Nothing reads it any more, now that a scope goes by key range;
        // dropping it takes a new database version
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
    ...whenClosed(noteCacheClosed),
  })
}

function toKey(scope: Scope, objectType: string, id: string): string {
  return `${scope}::${objectType}:${id}`
}

// Every key toKey makes for a scope: `;` is the character after `:`
function keysIn(scope: Scope): IDBKeyRange {
  return IDBKeyRange.bound(`${scope}::`, `${scope}:;`, false, true)
}

export type ObjectWrite =
  | { kind: 'put'; scope: Scope; object: PoolObject }
  | {
      kind: 'delete'
      scope: Scope
      objectType: string
      id: string
      // Leaves a version alone that is newer than this
      upTo?: string
    }

function stored(scope: Scope, object: PoolObject): StoredObject {
  return {
    key: toKey(scope, object.objectType, object.id),
    scope,
    objectType: object.objectType,
    id: object.id,
    data: object,
  }
}

// How far a scope has synced
export interface SyncState {
  scope: Scope
  syncedAt?: string
  cursor?: StoredCursor
}

// In order: an object removed and brought back before a flush must end up
// stored. With the sync state the objects are at in the same transaction, so
// what is stored never claims more, or less, than it holds (SYNC-G-316).
export async function writeObjects(
  writes: ObjectWrite[],
  syncStates: SyncState[] = []
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  const objects = tx.objectStore('objects')
  for (const write of writes) {
    if (write.kind === 'put') {
      void objects.put(stored(write.scope, write.object))
    } else {
      const key = toKey(write.scope, write.objectType, write.id)
      if (write.upTo === undefined) {
        void objects.delete(key)
      } else {
        const existing = await objects.get(key)
        if (existing && !isNewer(existing.data.updatedAt, write.upTo)) {
          void objects.delete(key)
        }
      }
    }
  }
  const meta = tx.objectStore('meta')
  for (const { scope, syncedAt, cursor } of syncStates) {
    if (syncedAt) {
      void meta.put({ key: `${SYNCED_AT_META_PREFIX}${scope}`, syncedAt })
    }
    if (cursor) {
      void meta.put({ key: `${CURSOR_META_PREFIX}${scope}`, ...cursor })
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
  pullCursor?: StoredCursor
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')

  const objectStore = tx.objectStore('objects')
  void objectStore.delete(keysIn(scope))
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

// Only where there is one: a first part of a scope stays known as that
export async function voidCursor(scope: Scope): Promise<void> {
  const db = await getDb()
  const tx = db.transaction('meta', 'readwrite')
  const entry = await tx.store.get(`${CURSOR_META_PREFIX}${scope}`)
  if (entry) {
    void tx.store.put({ ...entry, cursor: null })
  }
  await tx.done
}

export async function clearScope(scope: Scope): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  void tx.objectStore('objects').delete(keysIn(scope))
  void tx.objectStore('meta').delete(`${SYNCED_AT_META_PREFIX}${scope}`)
  void tx.objectStore('meta').delete(`${CURSOR_META_PREFIX}${scope}`)
  await tx.done
}

/**
 * Read only the lightweight metadata record from the cache.
 * Returns, per scope, when it last synced and its pull cursor. The active
 * workspace lives in localStorage; IDB doesn't track it.
 * The maps' keys are best-effort parsed into Scope — meta records persist
 * across schema changes and the parser skips anything it doesn't recognise.
 */
export async function loadMeta(): Promise<{
  syncedAt: Map<Scope, string>
  cursors: Map<Scope, StoredCursor>
}> {
  const db = await getDb()
  const tx = db.transaction('meta', 'readonly')
  const all = await tx.store.getAll()
  const syncedAt = new Map<Scope, string>()
  const cursors = new Map<Scope, StoredCursor>()
  for (const entry of all) {
    if (
      entry.key.startsWith(CURSOR_META_PREFIX) &&
      entry.cursor !== undefined &&
      entry.serverScope
    ) {
      const scope = Scope.parse(entry.key.slice(CURSOR_META_PREFIX.length))
      if (scope) {
        cursors.set(scope, {
          serverScope: entry.serverScope,
          cursor: entry.cursor,
        })
      }
    } else if (entry.key.startsWith(SYNCED_AT_META_PREFIX) && entry.syncedAt) {
      const scope = Scope.parse(entry.key.slice(SYNCED_AT_META_PREFIX.length))
      if (scope) syncedAt.set(scope, entry.syncedAt)
    }
  }
  return { syncedAt, cursors }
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
  const stored = await db.getAllFromIndex('objects', 'scopeAndType', [
    scope,
    objectType,
  ])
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
  emptyStores(tx)
  await tx.done
}
