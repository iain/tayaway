import { openDB, type IDBPDatabase, type IDBPTransaction } from 'idb'
import type { PoolObject, ObjectType } from '@/types/pool'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import { deleteDatabase } from '@/api/deleteDatabase'
import { whenClosed } from '@/api/storageClosed'
import { isNewer } from '@/utils/timestamps'

interface StoredObject {
  key: string
  scope: Scope
  objectType: ObjectType
  id: string
  data: PoolObject
}

interface MetaEntry {
  key: string
  syncedAt?: string
  // Stored with a whole copy of the scope, not with a first part of it. Null
  // when the copy can't be brought up to date, and has to load again.
  cursor?: string | null
  copyId?: string
  // How often a tab added changes to the copy
  timesChanged?: number
}

interface PoolCacheDB {
  objects: {
    key: string
    value: StoredObject
    indexes: { scopeAndType: [string, ObjectType] }
  }
  meta: {
    key: string
    value: MetaEntry
  }
}

// Bump this when the shape of what is cached changes: the cache then starts
// afresh. It is the version of the database, so a tab with an older build
// loses its connection first, and can't write to the new cache.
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
// Bumped to 34 when creations that wait to be sent were no longer cached:
// older caches have them among what the server sent.
// Bumped to 35 when it became the version of the database, which was 4.
// Bumped to 36 when each stored copy of a scope got an id: in older caches a
// part can have a cursor.
// Bumped to 37 when a closed cache came to be opened again; its shape is the
// same.
// Bumped to 38 when a cursor was no longer stored with the server's name of its
// scope: tabs with an older build ignore one without it.
// Bumped to 39 when each stored copy came to count its changes: tabs with an
// older build don't.
const CACHE_VERSION = 39

const OPEN_LIMIT_MS = 10_000
const SYNCED_AT_META_PREFIX = 'syncedAt:'
const CURSOR_META_PREFIX = 'cursor:'
const COPY_META_PREFIX = 'copy:'

const startedAt = Date.now()
// Tabs that start together can fail for the same passing cause
const STARTED_TOGETHER_MS = 10_000

let dbPromise: Promise<IDBPDatabase<PoolCacheDB>> | null = null
let timesClosed = 0

function getDb(): Promise<IDBPDatabase<PoolCacheDB>> {
  if (!dbPromise) {
    dbPromise = openOrReplaceCache()
  }
  return dbPromise
}

// By the browser, or by another tab that replaces it. The next use opens it
// again. It can be another cache by then, or an empty one, but what this page
// goes on to write is only added to the copies it knows (see writeObjects).
function noteCacheClosed(): void {
  timesClosed++
  dbPromise = null
}

// For reading in several steps, which have to come from the same cache
export function timesCacheClosed(): number {
  return timesClosed
}

// Everything in the cache is also at the server or in the command queue, so
// the page goes on without one it can't open, and nobody has to know. It can
// fail just once, and is all there is to show offline, so it is kept until a
// later start fails too: then it is damaged, or from a newer build than this
// one, and would stay so.
async function openOrReplaceCache(): Promise<IDBPDatabase<PoolCacheDB>> {
  let cache: IDBPDatabase<PoolCacheDB>
  try {
    cache = await openCurrentCache()
  } catch (error) {
    // One that closed was fine, and may be a newer build's by now
    const isReopened = timesClosed > 0
    if (error instanceof CacheInUse || isReopened) {
      throw error
    } else if (failedInEarlierStart()) {
      console.warn("Starting a new cache, as the old one can't open:", error)
      await deleteDatabase(STORAGE_NAMES.poolDb)
      cache = await openCurrentCache()
    } else {
      noteFailedStart()
      throw error
    }
  }
  localStorage.removeItem(STORAGE_NAMES.cacheFailedKey)
  return cache
}

function failedInEarlierStart(): boolean {
  const failedAt = localStorage.getItem(STORAGE_NAMES.cacheFailedKey)
  if (failedAt === null) {
    return false
  } else {
    const clockWasSetBack = Number(failedAt) > Date.now()
    return Number(failedAt) < startedAt - STARTED_TOGETHER_MS || clockWasSetBack
  }
}

// Keeps the first time, or quick reloads would put off replacing it
function noteFailedStart(): void {
  if (localStorage.getItem(STORAGE_NAMES.cacheFailedKey) === null) {
    localStorage.setItem(STORAGE_NAMES.cacheFailedKey, String(Date.now()))
  }
}

// Once it is open, or can't be
export async function cacheTried(): Promise<void> {
  await getDb().catch(() => {})
}

async function openCurrentCache(): Promise<IDBPDatabase<PoolCacheDB>> {
  const cache = await openCache()
  // A damaged one can open and still not be readable
  const tx = cache.transaction(['objects', 'meta'])
  const reading = tx
    .objectStore('meta')
    .get(`${CURSOR_META_PREFIX}${Scope.personal()}`)
  const results = await Promise.allSettled([reading, tx.done])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    // Else a new cache can't replace it. Only once the transaction ended, as
    // the connection stays open until then.
    cache.close()
    throw failed.reason
  }
  return cache
}

class CacheInUse extends Error {
  constructor() {
    super('Another tab uses the cache')
  }
}

// Tabs with an older build close theirs when asked, once they have stored what
// they were storing. Those from before they did would hold this up for ever,
// and the browser doesn't always say so: not when a third tab waits already.
async function openCache(): Promise<IDBPDatabase<PoolCacheDB>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const opening = openVersion(() => clearTimeout(timer))
  const gaveUp = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new CacheInUse())
      // It can still open later, when nothing uses it any more
      opening.then((cache) => cache.close()).catch(() => {})
    }, OPEN_LIMIT_MS)
  })
  try {
    return await Promise.race([opening, gaveUp])
  } finally {
    clearTimeout(timer)
  }
}

function openVersion(
  onUpgrade: () => void
): Promise<IDBPDatabase<PoolCacheDB>> {
  return openDB<PoolCacheDB>(STORAGE_NAMES.poolDb, CACHE_VERSION, {
    // Starts afresh, as everything in it is also at the server or in the queue
    upgrade(db) {
      onUpgrade()
      for (const name of Array.from(db.objectStoreNames)) {
        db.deleteObjectStore(name)
      }
      const objects = db.createObjectStore('objects', { keyPath: 'key' })
      objects.createIndex('scopeAndType', ['scope', 'objectType'])
      db.createObjectStore('meta', { keyPath: 'key' })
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

// Per scope the id of the stored copy that this page stored itself, or went on
// from.
const ourCopies = new Map<Scope, string>()

function copiesIn(meta: MetaEntry[]): Map<Scope, string> {
  const copies = new Map<Scope, string>()
  for (const { key, copyId } of meta) {
    if (key.startsWith(COPY_META_PREFIX) && copyId) {
      const scope = Scope.parse(key.slice(COPY_META_PREFIX.length))
      if (scope) copies.set(scope, copyId)
    }
  }
  return copies
}

// For a page that is about to load what is stored, of one scope or of all, so
// that its changes are added to that. Before it reads anything: when another
// tab replaces the copy meanwhile, the page has a mix, which isn't stored.
export async function goOnFromStored(only?: Scope): Promise<void> {
  const db = await getDb()
  for (const [scope, copyId] of copiesIn(await db.getAll('meta'))) {
    if (only === undefined || only === scope) {
      ourCopies.set(scope, copyId)
    }
  }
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
  // As it is in the meta entry
  cursor?: string | null
}

// In order: an object removed and brought back before a flush must end up
// stored. With the sync state the objects are at in the same transaction, so
// what is stored never claims more, or less, than it holds (SYNC-G-316).
//
// The changes belong to the copy that this page stored or went on from.
// Another tab can have replaced it since, with one that is older or newer than
// what the changes follow on from, so it takes none. Returns the scopes this
// goes for, which the page can join (see joinCopy). Not those with a first
// part, or nothing at all: that tab is still loading, or emptied the cache.
export async function writeObjects(
  writes: ObjectWrite[],
  syncStates: SyncState[] = []
): Promise<Scope[]> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  // When reading fails, this does too, and only one of them is awaited
  tx.done.catch(() => {})
  const objects = tx.objectStore('objects')
  const meta = tx.objectStore('meta')
  const rows = await meta.getAll()
  const storedCopies = copiesIn(rows)
  const isOurs = ({ scope }: { scope: Scope }) =>
    storedCopies.has(scope) && storedCopies.get(scope) === ourCopies.get(scope)
  const ourWrites = writes.filter(isOurs)
  for (const write of ourWrites) {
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
  const ourSyncStates = syncStates.filter(isOurs)
  for (const { scope, syncedAt, cursor } of ourSyncStates) {
    if (syncedAt) {
      void meta.put({ key: `${SYNCED_AT_META_PREFIX}${scope}`, syncedAt })
    }
    if (cursor !== undefined) {
      void meta.put({ key: `${CURSOR_META_PREFIX}${scope}`, cursor })
    }
  }
  for (const scope of scopesOf([...ourWrites, ...ourSyncStates])) {
    const {
      key,
      copyId,
      timesChanged = 0,
    } = rowOf(rows, COPY_META_PREFIX, scope)!
    void meta.put({ key, copyId, timesChanged: timesChanged + 1 })
  }
  await tx.done
  return scopesOf([...writes, ...syncStates]).filter(
    (scope) =>
      !isOurs({ scope }) && rowOf(rows, CURSOR_META_PREFIX, scope) !== undefined
  )
}

function scopesOf(items: { scope: Scope }[]): Scope[] {
  return [...new Set(items.map(({ scope }) => scope))]
}

function rowOf(
  rows: MetaEntry[],
  prefix: string,
  scope: Scope
): MetaEntry | undefined {
  return rows.find(({ key }) => key === `${prefix}${scope}`)
}

// Which copy of a scope is stored, and in what state
export interface StoredCopy {
  copyId?: string
  timesChanged?: number
  cursor?: string | null
}

export async function storedCopy(scope: Scope): Promise<StoredCopy> {
  const db = await getDb()
  return copyIn(await db.getAll('meta'), scope)
}

function copyIn(rows: MetaEntry[], scope: Scope): StoredCopy {
  const { copyId, timesChanged } = rowOf(rows, COPY_META_PREFIX, scope) ?? {}
  const { cursor } = rowOf(rows, CURSOR_META_PREFIX, scope) ?? {}
  return { copyId, timesChanged, cursor }
}

// Makes the stored copy of another tab one that both go on from, by storing
// everything this page holds of the scope in it. The page has to have caught
// up with the server since it read which copy that was. Then it holds all that
// tab had stored, and whatever that tab adds later follows on from it too.
// Does nothing when the copy changed since, as it can be newer again.
export async function joinCopy(
  copy: StoredCopy,
  objects: PoolObject[],
  { scope, syncedAt, cursor }: SyncState
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  const now = copyIn(await tx.objectStore('meta').getAll(), scope)
  const isUnchanged =
    now.copyId === copy.copyId &&
    now.timesChanged === copy.timesChanged &&
    now.cursor === copy.cursor
  if (isUnchanged) {
    let copyId = copy.copyId
    // One without a cursor has to load again, as that tab may miss changes: it
    // can't go on from this
    if (!copyId || !copy.cursor) {
      copyId = crypto.randomUUID()
    }
    // Counted, for another tab that is about to join too
    const timesChanged = (copy.timesChanged ?? 0) + 1
    putCopy(tx, { copyId, timesChanged }, objects, { scope, syncedAt, cursor })
    await tx.done
    ourCopies.set(scope, copyId)
  } else {
    await tx.done
  }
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
  cursor?: string | null
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  const copyId = crypto.randomUUID()
  putCopy(tx, { copyId }, objects, { scope, syncedAt, cursor })
  await tx.done
  ourCopies.set(scope, copyId)
}

function putCopy(
  tx: IDBPTransaction<PoolCacheDB, string[], 'readwrite'>,
  copy: { copyId: string; timesChanged?: number },
  objects: PoolObject[],
  { scope, syncedAt, cursor }: SyncState
): void {
  const meta = tx.objectStore('meta')
  void meta.put({ key: `${COPY_META_PREFIX}${scope}`, ...copy })

  const objectStore = tx.objectStore('objects')
  void objectStore.delete(keysIn(scope))
  for (const obj of objects) {
    void objectStore.put(stored(scope, obj))
  }

  if (syncedAt) {
    void meta.put({ key: `${SYNCED_AT_META_PREFIX}${scope}`, syncedAt })
  }
  // A replace without a cursor (a first load's first part) leaves none: an
  // older one no longer describes what is stored
  // Stryker disable next-line ConditionalExpression: a cursor row without a cursor reads as none
  if (cursor !== undefined) {
    void meta.put({ key: `${CURSOR_META_PREFIX}${scope}`, cursor })
  } else {
    void meta.delete(`${CURSOR_META_PREFIX}${scope}`)
  }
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
  void tx.objectStore('meta').delete(`${COPY_META_PREFIX}${scope}`)
  void tx.objectStore('meta').delete(`${SYNCED_AT_META_PREFIX}${scope}`)
  void tx.objectStore('meta').delete(`${CURSOR_META_PREFIX}${scope}`)
  await tx.done
}

/**
 * Read only the lightweight metadata record from the cache.
 * Returns, per scope, when it last synced and its pull cursor. The active
 * workspace lives in localStorage; IDB doesn't track it.
 * Skips anything it doesn't recognise.
 */
export async function loadMeta(): Promise<{
  syncedAt: Map<Scope, string>
  cursors: Map<Scope, string | null>
}> {
  const db = await getDb()
  const tx = db.transaction('meta', 'readonly')
  const all = await tx.store.getAll()
  const syncedAt = new Map<Scope, string>()
  const cursors = new Map<Scope, string | null>()
  for (const entry of all) {
    if (
      entry.key.startsWith(CURSOR_META_PREFIX) &&
      entry.cursor !== undefined
    ) {
      const scope = Scope.parse(entry.key.slice(CURSOR_META_PREFIX.length))
      if (scope) {
        cursors.set(scope, entry.cursor)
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

export { CACHE_VERSION }

// Also for a repair (SYNC-G-804): what waits to be sent is in the queue. A
// cache that can't be cleared is replaced (SYNC-G-106).
export async function clearAll(): Promise<void> {
  try {
    await clearStores()
  } catch (error) {
    console.warn("Replacing the cache, as it can't be cleared:", error)
    await deleteDatabase(STORAGE_NAMES.poolDb)
    dbPromise = null
  }
}

async function clearStores(): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['objects', 'meta'], 'readwrite')
  void tx.objectStore('objects').clear()
  void tx.objectStore('meta').clear()
  await tx.done
}
