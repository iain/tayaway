import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb'
import { byQueueOrder, type Rejection, type StoredCommand } from './commandDb'

function cmd(
  overrides: Partial<StoredCommand> & { id: string }
): StoredCommand {
  return {
    method: 'POST',
    path: '/api/events',
    createdAt: 1,
    ...overrides,
  }
}

describe('byQueueOrder', () => {
  // createdAt has millisecond resolution, so two rapid mutations can share a
  // timestamp; seq breaks the tie so replay preserves enqueue order. Rows
  // from before the seq field exist without one and sort as 0.
  it('orders by createdAt, breaking same-millisecond ties by seq', () => {
    const commands = [
      cmd({ id: 'third', createdAt: 5, seq: 3 }),
      cmd({ id: 'second', createdAt: 5, seq: 1 }),
      cmd({ id: 'first', createdAt: 3 }),
    ]

    const sorted = [...commands].sort(byQueueOrder)

    expect(sorted.map((c) => c.id)).toEqual(['first', 'second', 'third'])
  })
})

const DB_NAME = 'tayaway-command-queue'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// A database as an older build left it
function openAt(
  version: number,
  upgrade: (db: IDBDatabase) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, version)
    req.onupgradeneeded = () => upgrade(req.result)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Each store's key path and its indexes' key paths
async function shape(): Promise<Record<string, unknown>> {
  const db = await openAt(6, () => {})
  const tx = db.transaction(Array.from(db.objectStoreNames))
  const result: Record<string, unknown> = {}
  for (const name of Array.from(db.objectStoreNames)) {
    const store = tx.objectStore(name)
    const indexes: Record<string, unknown> = {}
    for (const index of Array.from(store.indexNames)) {
      indexes[index] = store.index(index).keyPath
    }
    result[name] = { keyPath: store.keyPath, indexes }
  }
  db.close()
  return result
}

const CURRENT_SHAPE = {
  commands: { keyPath: 'id', indexes: { workspaceId: 'workspaceId' } },
  meta: { keyPath: 'key', indexes: {} },
  rejections: { keyPath: 'id', indexes: {} },
}

function rejection(overrides: Partial<Rejection> & { id: string }): Rejection {
  return {
    label: null,
    reason: 'nope',
    method: 'POST',
    path: '/api/events',
    rejectedAt: 1,
    ...overrides,
  }
}

describe('commandDb', () => {
  let db: typeof import('./commandDb')

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.resetModules()
    db = await import('./commandDb')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('a database that stops working', () => {
    it('[SYNC-G-101] is opened again after the browser closed it', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      await db.addCommand({ method: 'POST', path: '/a' })
      forceCloseDatabase(open.mock.results[0]!.value.result)

      await db.addCommand({ method: 'POST', path: '/b' })

      expect(await db.count()).toBe(2)
    })

    it('[SYNC-G-101] is opened again after opening it failed', async () => {
      const newer = await openAt(99, () => {})
      newer.close()
      await expect(db.count()).rejects.toThrow()
      await request(indexedDB.deleteDatabase(newer.name))

      expect(await db.count()).toBe(0)
    })
  })

  describe('commands', () => {
    it('keeps a command with its own id, the time it was queued and its place', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(1_000)

      const id = await db.addCommand({
        method: 'PATCH',
        path: '/api/events/e-1',
        body: { title: 'x' },
      })

      expect(await db.getCommand(id)).toEqual({
        id,
        method: 'PATCH',
        path: '/api/events/e-1',
        body: { title: 'x' },
        createdAt: 1_000,
        seq: 1,
      })
    })

    it('gives every command a new id', async () => {
      const first = await db.addCommand({ method: 'POST', path: '/a' })
      const second = await db.addCommand({ method: 'POST', path: '/b' })

      expect(first).not.toEqual(second)
      expect(await db.count()).toBe(2)
    })

    it('hands commands back in the order they were queued, even within one millisecond', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(1_000)
      const paths = ['/1', '/2', '/3', '/4', '/5']
      for (const path of paths) {
        await db.addCommand({ method: 'POST', path })
      }

      const pending = await db.getPendingCommands()

      expect(pending.map((c) => c.path)).toEqual(paths)
      expect(pending.map((c) => c.seq)).toEqual([1, 2, 3, 4, 5])
    })

    it('forgets a removed command and leaves the rest', async () => {
      const gone = await db.addCommand({ method: 'POST', path: '/gone' })
      await db.addCommand({ method: 'POST', path: '/kept' })

      await db.removeCommand(gone)

      expect(await db.getCommand(gone)).toBeUndefined()
      expect((await db.getPendingCommands()).map((c) => c.path)).toEqual([
        '/kept',
      ])
      expect(await db.count()).toBe(1)
    })
  })

  describe('mutation numbers', () => {
    it('has no client before one is made', async () => {
      expect(await db.currentClientId()).toBeUndefined()
    })

    it('makes one client for all tabs that start at once', async () => {
      const [a, b] = await Promise.all([
        db.ensureClientId(),
        db.ensureClientId(),
      ])

      expect(a).toEqual(expect.any(String))
      expect(b).toBe(a)
      expect(await db.currentClientId()).toBe(a)
    })

    it('fails once when the client cannot be stored', async () => {
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      const put = IDBObjectStore.prototype.put
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(
        function (this: IDBObjectStore, value: unknown) {
          const request = put.call(this, value)
          this.transaction.abort()
          return request
        }
      )

      await expect(db.ensureClientId()).rejects.toThrow()
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(unhandled).not.toHaveBeenCalled()
      process.off('unhandledRejection', unhandled)
    })

    it('numbers the first command 1 under the client made before it', async () => {
      const clientId = await db.ensureClientId()

      expect(await db.assignMutationId('first')).toEqual({
        clientId,
        mutationId: 1,
      })
    })

    it('keeps the count when the client is asked for again', async () => {
      await db.assignMutationId('first')
      await db.ensureClientId()

      expect((await db.assignMutationId('second')).mutationId).toBe(2)
    })

    it('numbers commands one after another under one client', async () => {
      const first = await db.addCommand({ method: 'POST', path: '/a' })
      const second = await db.addCommand({ method: 'POST', path: '/b' })

      const a = await db.assignMutationId(first)
      const b = await db.assignMutationId(second)

      expect(a.mutationId).toBe(1)
      expect(b).toEqual({ clientId: a.clientId, mutationId: 2 })
      expect(await db.currentClientId()).toBe(a.clientId)
    })

    it('stores the numbers on the command', async () => {
      const id = await db.addCommand({ method: 'POST', path: '/a' })

      const numbers = await db.assignMutationId(id)

      expect(await db.getCommand(id)).toMatchObject(numbers)
    })

    it('gives a command the same numbers every time it is sent', async () => {
      const id = await db.addCommand({ method: 'POST', path: '/a' })
      const first = await db.assignMutationId(id)

      const again = await db.assignMutationId(id)
      const next = await db.assignMutationId(
        await db.addCommand({ method: 'POST', path: '/b' })
      )

      expect(again).toEqual(first)
      expect(next.mutationId).toBe(2)
    })

    it('still uses up a number for a command that is gone', async () => {
      const numbers = await db.assignMutationId('gone')

      expect(numbers.mutationId).toBe(1)
      expect(await db.getCommand('gone')).toBeUndefined()
      expect(await db.count()).toBe(0)
    })
  })

  describe('storage marker', () => {
    it('reads back the marker it was given', async () => {
      expect(await db.getStorageMarker()).toBeUndefined()

      await db.setStorageMarker('m-1')
      await db.setStorageMarker('m-2')

      expect(await db.getStorageMarker()).toBe('m-2')
    })

    it('keeps the marker apart from the client', async () => {
      await db.setStorageMarker('m-1')

      expect(await db.currentClientId()).toBeUndefined()
    })
  })

  describe('rejections', () => {
    it('lists rejections oldest first', async () => {
      await db.addRejection(rejection({ id: 'r-late', rejectedAt: 30 }))
      await db.addRejection(rejection({ id: 'r-early', rejectedAt: 10 }))
      await db.addRejection(rejection({ id: 'r-mid', rejectedAt: 20 }))

      expect((await db.getRejections()).map((r) => r.id)).toEqual([
        'r-early',
        'r-mid',
        'r-late',
      ])
    })

    it('replaces a rejection kept under the same id', async () => {
      await db.addRejection(rejection({ id: 'r-1', reason: 'first' }))
      await db.addRejection(rejection({ id: 'r-1', reason: 'second' }))

      expect(await db.getRejections()).toEqual([
        rejection({ id: 'r-1', reason: 'second' }),
      ])
    })

    it('forgets an acknowledged rejection', async () => {
      await db.addRejection(rejection({ id: 'r-1' }))
      await db.addRejection(rejection({ id: 'r-2' }))

      await db.removeRejection('r-1')

      expect((await db.getRejections()).map((r) => r.id)).toEqual(['r-2'])
    })
  })

  describe('clearAll', () => {
    it('[SYNC-G-106] forgets commands, rejections and the client, so the next queue is a new client', async () => {
      const id = await db.addCommand({ method: 'POST', path: '/a' })
      const before = await db.assignMutationId(id)
      await db.addRejection(rejection({ id: 'r-1' }))
      await db.setStorageMarker('m-1')

      await db.clearAll()

      expect(await db.count()).toBe(0)
      expect(await db.getRejections()).toEqual([])
      expect(await db.currentClientId()).toBeUndefined()
      expect(await db.getStorageMarker()).toBeUndefined()
      const after = await db.assignMutationId('next')
      expect(after.mutationId).toBe(1)
      expect(after.clientId).not.toEqual(before.clientId)
    })
  })

  describe('upgrading an older database', () => {
    it('opens the database once for all calls', async () => {
      const open = vi.spyOn(indexedDB, 'open')

      await db.count()
      await db.getRejections()

      expect(open).toHaveBeenCalledTimes(1)
    })

    it('creates every store and index on a new device', async () => {
      await db.count()

      expect(await shape()).toEqual(CURRENT_SHAPE)
    })

    it('drops the old status and createdAt indexes and keeps the queued commands', async () => {
      const old = await openAt(1, (raw) => {
        const store = raw.createObjectStore('commands', { keyPath: 'id' })
        store.createIndex('status', 'status')
        store.createIndex('createdAt', 'createdAt')
      })
      await request(
        old
          .transaction('commands', 'readwrite')
          .objectStore('commands')
          .add(cmd({ id: 'c-old' }))
      )
      old.close()

      const pending = await db.getPendingCommands()

      expect(pending.map((c) => c.id)).toEqual(['c-old'])
      expect(await shape()).toEqual(CURRENT_SHAPE)
    })

    it('upgrades a first-version database that never had those indexes', async () => {
      const old = await openAt(1, (raw) => {
        raw.createObjectStore('commands', { keyPath: 'id' })
      })
      old.close()

      await db.count()

      expect(await shape()).toEqual(CURRENT_SHAPE)
    })

    it('keeps a workspace index that is already there', async () => {
      const old = await openAt(2, (raw) => {
        const store = raw.createObjectStore('commands', { keyPath: 'id' })
        store.createIndex('workspaceId', 'workspaceId', { unique: true })
      })
      old.close()

      await db.count()

      const check = await openAt(6, () => {})
      const index = check
        .transaction('commands')
        .objectStore('commands')
        .index('workspaceId')
      expect(index.unique).toBe(true)
      check.close()
    })

    it('keeps the stores and rows a database already has', async () => {
      const old = await openAt(5, (raw) => {
        const store = raw.createObjectStore('commands', { keyPath: 'id' })
        store.createIndex('workspaceId', 'workspaceId')
        raw.createObjectStore('meta', { keyPath: 'key' })
        raw.createObjectStore('rejections', { keyPath: 'id' })
      })
      await request(
        old
          .transaction('rejections', 'readwrite')
          .objectStore('rejections')
          .put(rejection({ id: 'r-kept' }))
      )
      old.close()

      expect(await db.getRejections()).toEqual([rejection({ id: 'r-kept' })])
      expect(await shape()).toEqual(CURRENT_SHAPE)
    })

    it('adds the rejections store to a database that has the rest, keeping its client', async () => {
      const old = await openAt(5, (raw) => {
        const store = raw.createObjectStore('commands', { keyPath: 'id' })
        store.createIndex('workspaceId', 'workspaceId')
        store.createIndex('createdAt', 'createdAt')
        raw.createObjectStore('meta', { keyPath: 'key' })
      })
      await request(
        old
          .transaction('meta', 'readwrite')
          .objectStore('meta')
          .put({ key: 'client', clientId: 'kept', lastMutationId: 7 })
      )
      old.close()

      const numbers = await db.assignMutationId('next')

      expect(numbers).toEqual({ clientId: 'kept', mutationId: 8 })
      expect(await shape()).toEqual(CURRENT_SHAPE)
    })
  })
})
