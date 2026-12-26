import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Scope } from './scope'
import { makeEvent } from '@/test/factories'

const DB_NAME = 'tayaway-pool-cache'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// A database as an older build left it, or the current one when the
// version is the current one
function openAt(
  version: number,
  upgrade: (db: IDBDatabase) => void = () => {}
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, version)
    req.onupgradeneeded = () => upgrade(req.result)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function putRows(
  db: IDBDatabase,
  store: string,
  rows: unknown[]
): Promise<void> {
  const tx = db.transaction(store, 'readwrite')
  for (const row of rows) {
    await request(tx.objectStore(store).put(row))
  }
}

async function rowsIn(db: IDBDatabase, store: string): Promise<unknown[]> {
  return request(db.transaction(store).objectStore(store).getAll())
}

async function shape(db: IDBDatabase): Promise<Record<string, unknown>> {
  const names = Array.from(db.objectStoreNames)
  const tx = db.transaction(names)
  const result: Record<string, unknown> = {}
  for (const name of names) {
    const store = tx.objectStore(name)
    const indexes: Record<string, unknown> = {}
    for (const index of Array.from(store.indexNames)) {
      indexes[index] = store.index(index).keyPath
    }
    result[name] = { keyPath: store.keyPath, indexes }
  }
  return result
}

const CURRENT_SHAPE = {
  objects: {
    keyPath: 'key',
    indexes: { scope: 'scope', scopeAndType: ['scope', 'objectType'] },
  },
  meta: { keyPath: 'key', indexes: {} },
  pendingUpdates: { keyPath: 'key', indexes: {} },
}

function version1(raw: IDBDatabase) {
  const objects = raw.createObjectStore('objects', { keyPath: 'key' })
  objects.createIndex('objectType', 'objectType')
  raw.createObjectStore('meta', { keyPath: 'key' })
}

function version2(raw: IDBDatabase) {
  version1(raw)
  raw.createObjectStore('pendingUpdates', { keyPath: 'key' })
}

function version3(raw: IDBDatabase) {
  const objects = raw.createObjectStore('objects', { keyPath: 'key' })
  objects.createIndex('objectType', 'objectType')
  objects.createIndex('scope', 'scope')
  raw.createObjectStore('meta', { keyPath: 'key' })
  raw.createObjectStore('pendingUpdates', { keyPath: 'key' })
}

describe('poolDb', () => {
  let poolDb: typeof import('./poolDb')

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.resetModules()
    poolDb = await import('./poolDb')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the database once for all calls', async () => {
    const open = vi.spyOn(indexedDB, 'open')

    await poolDb.loadMeta()
    await poolDb.loadPendingUpdatesFromDb()

    expect(open).toHaveBeenCalledTimes(1)
  })

  describe('upgrading an older database', () => {
    it('creates every store and index on a new device', async () => {
      await poolDb.loadMeta()

      const db = await openAt(4)
      expect(await shape(db)).toEqual(CURRENT_SHAPE)
      db.close()
    })

    it('wipes a cache from before scopes, which cannot say whose its rows are', async () => {
      const old = await openAt(2, version2)
      await putRows(old, 'objects', [{ key: 'event:e-1', objectType: 'event' }])
      await putRows(old, 'meta', [{ key: 'cacheVersion', cacheVersion: 10 }])
      await putRows(old, 'pendingUpdates', [{ key: 'event:e-1', updates: [] }])
      old.close()

      await poolDb.loadMeta()

      const db = await openAt(4)
      expect(await shape(db)).toEqual(CURRENT_SHAPE)
      expect(await rowsIn(db, 'objects')).toEqual([])
      expect(await rowsIn(db, 'meta')).toEqual([])
      expect(await rowsIn(db, 'pendingUpdates')).toEqual([])
      db.close()
    })

    it('upgrades a first-version cache that had no pending updates yet', async () => {
      const old = await openAt(1, version1)
      old.close()

      await poolDb.loadMeta()

      const db = await openAt(4)
      expect(await shape(db)).toEqual(CURRENT_SHAPE)
      db.close()
    })

    it('keeps a scoped cache, swapping in the compound index', async () => {
      const old = await openAt(3, version3)
      const scope = Scope.workspace('ws-1')
      const event = makeEvent({ id: 'e-1' })
      await putRows(old, 'objects', [
        {
          key: `${scope}::event:e-1`,
          scope,
          objectType: 'event',
          id: 'e-1',
          data: event,
        },
      ])
      await putRows(old, 'meta', [
        { key: 'cacheVersion', cacheVersion: poolDb.CACHE_VERSION },
      ])
      await putRows(old, 'pendingUpdates', [{ key: 'event:e-1', updates: [] }])
      old.close()

      expect(await poolDb.loadObjectsByType(scope, 'event')).toEqual([event])
      expect(await poolDb.loadPendingUpdatesFromDb()).toEqual(
        new Map([['event:e-1', []]])
      )
      const db = await openAt(4)
      expect(await shape(db)).toEqual(CURRENT_SHAPE)
      db.close()
    })
  })

  describe('opening it again', () => {
    const ws = Scope.workspace('ws-1')
    const waiting = new Map([['event:e-1', []]])

    async function openAgain(): Promise<void> {
      vi.resetModules()
      poolDb = await import('./poolDb')
    }

    it('keeps what this version stored', async () => {
      const event = makeEvent()
      await poolDb.savePendingUpdates(waiting)
      await poolDb.replaceScope(ws, [event])

      await openAgain()

      expect(await poolDb.loadObjectsByType(ws, 'event')).toEqual([event])
      expect(await poolDb.loadPendingUpdatesFromDb()).toEqual(waiting)
    })

    it("[SYNC-G-804] keeps the waiting changes after the server's data was cleared", async () => {
      await poolDb.savePendingUpdates(waiting)
      await poolDb.clearServerData()

      await openAgain()

      expect(await poolDb.loadPendingUpdatesFromDb()).toEqual(waiting)
    })

    // Another tab can store its latest changes in a cache that was just emptied
    it('empties a cache in which no scope was stored whole yet', async () => {
      await poolDb.clearAll()
      await poolDb.writeObjects([
        { kind: 'put', scope: ws, object: makeEvent() },
      ])

      await openAgain()

      expect(await poolDb.loadObjectsByType(ws, 'event')).toEqual([])
    })

    it('empties what another version stored', async () => {
      await poolDb.savePendingUpdates(waiting)
      await poolDb.replaceScope(ws, [makeEvent()], 't1')
      const db = await openAt(4)
      await putRows(db, 'meta', [
        { key: 'cacheVersion', cacheVersion: poolDb.CACHE_VERSION - 1 },
      ])

      await openAgain()
      await poolDb.loadMeta()

      expect(await rowsIn(db, 'objects')).toEqual([])
      expect(await rowsIn(db, 'meta')).toEqual([])
      expect(await rowsIn(db, 'pendingUpdates')).toEqual([])
      db.close()
    })
  })

  it('deletes an object up to a version, and keeps a newer one', async () => {
    const ws = Scope.workspace('ws-1')
    const old = makeEvent({ updatedAt: '2026-01-01T00:00:00.100Z' })
    const newer = makeEvent({ updatedAt: '2026-01-01T00:00:00.100001Z' })
    const upToOld = {
      kind: 'delete',
      scope: ws,
      objectType: 'event',
      id: old.id,
      upTo: old.updatedAt,
    } as const
    const stored = () => poolDb.loadObjectsByType(ws, 'event')

    await poolDb.writeObjects([
      { kind: 'put', scope: ws, object: old },
      upToOld,
    ])
    expect(await stored()).toEqual([])

    await poolDb.writeObjects([
      { kind: 'put', scope: ws, object: newer },
      upToOld,
    ])
    expect(await stored()).toEqual([newer])

    await poolDb.writeObjects([
      { ...upToOld, upTo: newer.updatedAt },
      { kind: 'put', scope: ws, object: newer },
    ])
    expect(await stored()).toEqual([newer])
  })

  describe('replaceScope', () => {
    // A first load's first part brings no cursor, and the stored one no
    // longer describes what the scope holds
    it('drops the stored cursor when a replace brings none', async () => {
      const ws = Scope.workspace('ws-1')
      await poolDb.replaceScope(ws, [], 't1', {
        serverScope: 'workspace:ws-1',
        cursor: 'c1',
      })

      await poolDb.replaceScope(ws, [])

      expect((await poolDb.loadMeta()).cursors).toEqual(new Map())
    })

    it('keeps the stored sync time when a replace brings none', async () => {
      const ws = Scope.workspace('ws-1')
      await poolDb.replaceScope(ws, [], 't1')

      await poolDb.replaceScope(ws, [])

      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt).toEqual(new Map([[ws, 't1']]))
    })
  })

  describe('clearScope', () => {
    it('[SYNC-G-701] leaves no row of a lost scope', async () => {
      const lost = Scope.workspace('ws-1')
      await poolDb.replaceScope(lost, [makeEvent()], 't1', {
        serverScope: 'workspace:ws-1',
        cursor: 'c1',
      })
      await poolDb.writeObjects(
        [],
        [{ scope: Scope.workspace('ws-2'), syncedAt: 't1' }]
      )

      await poolDb.clearScope(lost)

      const db = await openAt(4)
      expect(await rowsIn(db, 'objects')).toEqual([])
      expect(await rowsIn(db, 'meta')).toEqual([
        { key: 'cacheVersion', cacheVersion: poolDb.CACHE_VERSION },
        { key: 'syncedAt:workspace:ws-2', syncedAt: 't1' },
      ])
      db.close()
    })
  })

  describe('loadMeta', () => {
    // The keys are a stored format: a new build reads what an older one wrote
    it('reads meta rows as earlier builds wrote them', async () => {
      await poolDb.loadMeta()
      const db = await openAt(4)
      await putRows(db, 'meta', [
        { key: 'cacheVersion', cacheVersion: poolDb.CACHE_VERSION },
        { key: 'syncedAt:workspace:ws-1', syncedAt: 't1' },
        {
          key: 'cursor:workspace:ws-1',
          serverScope: 'workspace:ws-1',
          cursor: 'c1',
        },
      ])
      db.close()

      const ws1 = Scope.workspace('ws-1')
      expect(await poolDb.loadMeta()).toEqual({
        syncedAt: new Map([[ws1, 't1']]),
        cursors: new Map([
          [ws1, { serverScope: 'workspace:ws-1', cursor: 'c1' }],
        ]),
      })
    })

    it('skips rows it cannot read', async () => {
      await poolDb.writeObjects(
        [],
        [{ scope: Scope.personal(), syncedAt: 't-personal' }]
      )
      const db = await openAt(4)
      await putRows(db, 'meta', [
        { key: 'cacheVersion' },
        { key: 'syncedAt:bogus', syncedAt: 't' },
        { key: 'syncedAt:workspace:ws-1' },
        { key: 'cursor:bogus', serverScope: 's', cursor: 'c' },
        { key: 'cursor:workspace:ws-1', serverScope: 's' },
        { key: 'cursor:workspace:ws-2', cursor: 'c' },
        { key: 'something-else', syncedAt: 't' },
      ])
      db.close()

      expect(await poolDb.loadMeta()).toEqual({
        syncedAt: new Map([[Scope.personal(), 't-personal']]),
        cursors: new Map(),
      })
    })
  })
})
