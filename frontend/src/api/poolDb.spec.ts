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
    indexes: { scopeAndType: ['scope', 'objectType'] },
  },
  meta: { keyPath: 'key', indexes: {} },
}

// As builds from before the database's version was the cache's left it
function olderShape(raw: IDBDatabase) {
  const objects = raw.createObjectStore('objects', { keyPath: 'key' })
  objects.createIndex('scope', 'scope')
  objects.createIndex('scopeAndType', ['scope', 'objectType'])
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
    await poolDb.loadObjectsByType(Scope.personal(), 'workspace')

    expect(open).toHaveBeenCalledTimes(1)
  })

  describe('upgrading an older database', () => {
    it('creates every store and index on a new device', async () => {
      await poolDb.loadMeta()

      const db = await openAt(poolDb.CACHE_VERSION)
      expect(await shape(db)).toEqual(CURRENT_SHAPE)
      db.close()
    })

    it('starts afresh from an older version', async () => {
      const old = await openAt(4, olderShape)
      await putRows(old, 'objects', [{ key: 'event:e-1', objectType: 'event' }])
      await putRows(old, 'meta', [{ key: 'cacheVersion', cacheVersion: 34 }])
      old.close()

      await poolDb.loadMeta()

      const db = await openAt(poolDb.CACHE_VERSION)
      expect(await shape(db)).toEqual(CURRENT_SHAPE)
      expect(await rowsIn(db, 'objects')).toEqual([])
      expect(await rowsIn(db, 'meta')).toEqual([])
      db.close()
    })

    // It would store its latest changes with a cursor, as if the rest was
    // still there
    it('[SYNC-G-316] ends the writes of a tab with an older build', async () => {
      const old = await openAt(4, olderShape)
      old.onversionchange = () => old.close()

      await poolDb.loadMeta()

      await expect(
        putRows(old, 'meta', [{ key: 'cursor:workspace:ws-1', cursor: 'c' }])
      ).rejects.toThrow()
    })
  })

  describe('opening it again', () => {
    const ws = Scope.workspace('ws-1')

    async function openAgain(): Promise<void> {
      vi.resetModules()
      poolDb = await import('./poolDb')
    }

    it('keeps what this version stored', async () => {
      const event = makeEvent()
      await poolDb.replaceScope(ws, [event])

      await openAgain()

      expect(await poolDb.loadObjectsByType(ws, 'event')).toEqual([event])
    })
  })

  describe('with another tab', () => {
    const ws = Scope.workspace('ws-1')
    let otherTab: typeof poolDb

    beforeEach(async () => {
      vi.resetModules()
      otherTab = await import('./poolDb')
    })

    function change(tab: typeof poolDb, id: string, cursor: string) {
      return tab.writeObjects(
        [{ kind: 'put', scope: ws, object: makeEvent({ id }) }],
        [{ scope: ws, syncedAt: cursor, cursor }]
      )
    }

    async function storedIds(): Promise<string[]> {
      const events = await poolDb.loadObjectsByType(ws, 'event')
      return events.map(({ id }) => id)
    }

    it('[SYNC-G-316] stores no changes once a repair there emptied the cache', async () => {
      await poolDb.replaceScope(ws, [makeEvent({ id: 'e-1' })])
      await otherTab.clearAll()
      await otherTab.replaceScope(Scope.personal(), [])

      await change(poolDb, 'e-2', 'c2')

      expect(await storedIds()).toEqual([])
      expect(await poolDb.loadMeta()).toEqual({
        syncedAt: new Map(),
        cursors: new Map(),
      })
    })

    it('[SYNC-G-316] adds no changes to a first part that tab stored since', async () => {
      await poolDb.replaceScope(ws, [], 'c1', 'c1')
      await otherTab.replaceScope(ws, [makeEvent({ id: 'e-first' })])

      await change(poolDb, 'e-2', 'c2')
      expect(await storedIds()).toEqual(['e-first'])
      expect((await poolDb.loadMeta()).cursors).toEqual(new Map())

      await change(otherTab, 'e-rest', 'c3')
      expect(await storedIds()).toEqual(['e-first', 'e-rest'])
      expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c3')
    })

    it('[SYNC-G-316] leaves a whole copy that tab stored since as it is, and says so', async () => {
      await poolDb.replaceScope(ws, [], 'c1', 'c1')
      await otherTab.replaceScope(ws, [], 'c2', 'c2')

      expect(await change(poolDb, 'e-3', 'c3')).toMatchObject([{ scope: ws }])
      expect(await change(otherTab, 'e-4', 'c4')).toEqual([])

      expect(await storedIds()).toEqual(['e-4'])
      expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c4')
    })

    it('says so too when nothing changed', async () => {
      await poolDb.replaceScope(ws, [], 'c1', 'c1')
      await otherTab.replaceScope(ws, [], 'c2', 'c2')

      const left = await poolDb.writeObjects([], [{ scope: ws, cursor: 'c3' }])

      expect(left).toMatchObject([{ scope: ws }])
      expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c2')
    })

    it('does not say so of a first part', async () => {
      await poolDb.replaceScope(ws, [], 'c1', 'c1')
      await otherTab.replaceScope(ws, [])

      expect(await change(poolDb, 'e-2', 'c2')).toEqual([])
    })

    describe('joining the copy of that tab', () => {
      const mine = [makeEvent({ id: 'e-mine' })]

      beforeEach(async () => {
        await poolDb.replaceScope(ws, [], 'c1', 'c1')
        await otherTab.replaceScope(
          ws,
          [makeEvent({ id: 'e-old' })],
          'c2',
          'c2'
        )
      })

      const join = (cursor: string) => joinFrom(poolDb, cursor)

      async function copyFoundBy(tab: typeof poolDb) {
        const [copy] = await change(tab, 'e-left-out', 'c-left-out')
        return copy!
      }

      async function joinFrom(tab: typeof poolDb, cursor: string) {
        const copy = await copyFoundBy(tab)
        await tab.joinCopy(copy, mine, {
          scope: ws,
          syncedAt: cursor,
          cursor,
        })
      }

      it('[SYNC-G-319] makes it one copy, which both tabs go on from', async () => {
        await join('c3')
        expect(await storedIds()).toEqual(['e-mine'])
        expect(await poolDb.loadMeta()).toEqual({
          syncedAt: new Map([[ws, 'c3']]),
          cursors: new Map([[ws, 'c3']]),
        })

        expect(await change(otherTab, 'e-4', 'c4')).toEqual([])
        expect(await change(poolDb, 'e-5', 'c5')).toEqual([])

        expect(await storedIds()).toEqual(['e-4', 'e-5', 'e-mine'])
        expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c5')
      })

      // What it wrote can be newer than what this page holds
      it.each([
        ['wrote to it', () => change(otherTab, 'e-new', 'c2')],
        ['stored another', () => otherTab.replaceScope(ws, [], 'c2', 'c2')],
        ['has to load it again', () => otherTab.voidCursor(ws)],
        ['emptied the cache', () => otherTab.clearAll()],
      ])('[SYNC-G-316] does nothing once that tab %s', async (_, since) => {
        const copy = await copyFoundBy(poolDb)
        await since()
        const before = [await storedIds(), await poolDb.loadMeta()]

        await poolDb.joinCopy(copy, mine, { scope: ws, cursor: 'c3' })

        expect([await storedIds(), await poolDb.loadMeta()]).toEqual(before)
        await change(poolDb, 'e-6', 'c6')
        expect(await storedIds()).not.toContain('e-6')
      })

      it('[SYNC-G-316] does nothing once a third tab joined it', async () => {
        vi.resetModules()
        const thirdTab = await import('./poolDb')
        const copy = await copyFoundBy(poolDb)
        await joinFrom(thirdTab, 'c4')

        await poolDb.joinCopy(copy, [], { scope: ws, cursor: 'c3' })

        expect(await storedIds()).toEqual(['e-mine'])
        expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c4')
      })

      // It failed its checksum, which a cursor would hide
      it('[SYNC-G-313] gives no cursor to one that has to load again, from any tab that shares it', async () => {
        await join('c3')
        await otherTab.voidCursor(ws)

        await change(poolDb, 'e-4', 'c4')

        expect((await poolDb.loadMeta()).cursors.get(ws)).toBeNull()
      })

      it('[SYNC-G-316] takes over one that has to load again, as that tab may miss changes', async () => {
        await otherTab.voidCursor(ws)

        await join('c3')

        expect(await change(otherTab, 'e-4', 'c4')).toMatchObject([
          { scope: ws },
        ])
        expect(await change(poolDb, 'e-5', 'c5')).toEqual([])
        expect(await storedIds()).toEqual(['e-5', 'e-mine'])
        expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c5')
      })
    })

    it('adds changes to a copy of that tab it went on from', async () => {
      await otherTab.replaceScope(ws, [])
      await poolDb.goOnFromStored(Scope.personal())
      await change(poolDb, 'e-0', 'c2')
      expect(await storedIds()).toEqual([])

      await poolDb.goOnFromStored(ws)
      await change(poolDb, 'e-1', 'c2')

      expect(await storedIds()).toEqual(['e-1'])
      expect((await poolDb.loadMeta()).cursors.get(ws)).toBe('c2')
    })

    it('goes on from every stored copy when it is given no scope', async () => {
      await otherTab.replaceScope(ws, [])

      await poolDb.goOnFromStored()
      await change(poolDb, 'e-1', 'c1')

      expect(await storedIds()).toEqual(['e-1'])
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
    await poolDb.replaceScope(ws, [])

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
      await poolDb.replaceScope(ws, [], 't1', 'c1')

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
      await poolDb.replaceScope(lost, [makeEvent()], 't1', 'c1')
      await poolDb.replaceScope(Scope.workspace('ws-2'), [], 't1')

      await poolDb.clearScope(lost)

      const db = await openAt(poolDb.CACHE_VERSION)
      expect(await rowsIn(db, 'objects')).toEqual([])
      expect(await rowsIn(db, 'meta')).toEqual([
        { key: 'copy:workspace:ws-2', copyId: expect.any(String) },
        { key: 'syncedAt:workspace:ws-2', syncedAt: 't1' },
      ])
      db.close()
    })
  })

  describe('loadMeta', () => {
    // The keys are a stored format: a new build reads what an older one wrote
    it('reads meta rows as earlier builds wrote them', async () => {
      await poolDb.loadMeta()
      const db = await openAt(poolDb.CACHE_VERSION)
      await putRows(db, 'meta', [
        { key: 'copy:workspace:ws-1', copyId: 'copy-1' },
        { key: 'syncedAt:workspace:ws-1', syncedAt: 't1' },
        {
          key: 'cursor:workspace:ws-1',
          cursor: 'c1',
        },
      ])
      db.close()

      const ws1 = Scope.workspace('ws-1')
      expect(await poolDb.loadMeta()).toEqual({
        syncedAt: new Map([[ws1, 't1']]),
        cursors: new Map([[ws1, 'c1']]),
      })
    })

    it('skips rows it cannot read', async () => {
      await poolDb.replaceScope(Scope.personal(), [], 't-personal')
      const db = await openAt(poolDb.CACHE_VERSION)
      await putRows(db, 'meta', [
        { key: 'syncedAt:bogus', syncedAt: 't' },
        { key: 'syncedAt:workspace:ws-1' },
        { key: 'cursor:bogus', cursor: 'c' },
        { key: 'cursor:workspace:ws-1' },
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
