import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { openDB } from 'idb'
import { createPinia, setActivePinia } from 'pinia'
import { PROTOCOL_VERSION } from './protocolVersion'
import type { SyncState } from './poolDb'
import { Scope } from './scope'
import { STORAGE_NAMES } from './storageNames'
import { WORKSPACE_ID_STORAGE_KEY } from '@/stores/workspace'
import {
  makeDatePoll,
  makeEvent,
  makeMember,
  makeTaskList,
  makeWorkspace,
} from '@/test/factories'
import type { PoolObject } from '@/types/pool'

// What poolPersistence asks of the socket store, kept in plain maps
interface FakeSocketStore {
  hasSynced: boolean
  appShown: boolean
  syncedAt: Map<string, string>
  cursors: Map<string, string>
  getSyncedAt(workspaceId: string): string | undefined
  getCursor(scope: Scope): string | undefined
  restoreScope(state: SyncState): void
  leaveWorkspace(workspaceId: string): void
  arrived: Set<Scope>
  hasArrived(scope: Scope): boolean
  state: string
  caughtUpScopes: Scope[]
}

function fakeSocketStore(): FakeSocketStore {
  return {
    hasSynced: false,
    appShown: false,
    syncedAt: new Map(),
    cursors: new Map(),
    getSyncedAt(id) {
      return this.syncedAt.get(id)
    },
    getCursor(scope) {
      return this.cursors.get(scope)
    },
    restoreScope({ scope, syncedAt, cursor }) {
      const workspaceId = Scope.workspaceId(scope)
      if (workspaceId && syncedAt) this.syncedAt.set(workspaceId, syncedAt)
      if (cursor) this.cursors.set(scope, cursor)
    },
    leaveWorkspace: vi.fn(),
    arrived: new Set(),
    hasArrived(scope) {
      return this.arrived.has(scope)
    },
    state: 'authenticated',
    caughtUpScopes: [Scope.personal(), Scope.workspace('ws-1')],
  }
}

const socket = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => socket.store,
}))

const WORKSPACE = Scope.workspace('ws-1')
// Sync times recent enough that the cache is still trusted
const OLD = new Date(Date.now() - 60_000).toISOString()
const NEW = new Date().toISOString()

describe('poolPersistence against IndexedDB', () => {
  let poolDb: typeof import('./poolDb')
  let poolPersistence: typeof import('./poolPersistence').poolPersistence
  let objectPool: typeof import('@/stores/objectPool')
  let syncEvents: typeof import('./syncEvents')
  let writesDone: typeof import('./cacheWrites').writesDone
  let ws: FakeSocketStore

  function store(scope: Scope, objects: PoolObject[]): Promise<unknown> {
    return poolDb.writeObjects(
      objects.map((object) => ({ kind: 'put', scope, object }))
    )
  }

  // With an object, as the last build whose database had a version of its own
  // stored it
  async function storeOlderCache(object: PoolObject): Promise<void> {
    const db = await openDB(STORAGE_NAMES.poolDb, 4, {
      upgrade(raw) {
        raw.createObjectStore('objects', { keyPath: 'key' })
        raw.createObjectStore('meta', { keyPath: 'key' })
        raw.createObjectStore('pendingUpdates', { keyPath: 'key' })
      },
    })
    const { id, objectType } = object
    await db.put('objects', {
      key: `${WORKSPACE}::${objectType}:${id}`,
      scope: WORKSPACE,
      objectType,
      id,
      data: object,
    })
    await db.put('meta', { key: 'cacheVersion', cacheVersion: 34 })
    db.close()
  }

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.resetModules()
    poolDb = await import('./poolDb')
    poolPersistence = (await import('./poolPersistence')).poolPersistence
    objectPool = await import('@/stores/objectPool')
    syncEvents = await import('./syncEvents')
    writesDone = (await import('./cacheWrites')).writesDone
    setActivePinia(createPinia())
    ws = fakeSocketStore()
    socket.store = ws
    localStorage.setItem(WORKSPACE_ID_STORAGE_KEY, 'ws-1')
  })

  afterEach(() => {
    poolPersistence.stopPersisting()
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('loading the cache', () => {
    // A slow start goes on without the cache, so the server's data can come
    // before it was read
    it('replaces a cache of an older version, and keeps what is stored meanwhile', async () => {
      await storeOlderCache(makeEvent({ id: 'old' }))
      const personal = makeWorkspace({ id: 'ws-1' })

      const loading = poolPersistence.loadFromCache()
      await poolDb.replaceScope(Scope.personal(), [personal])
      await loading

      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'workspace')
      ).toEqual([personal])
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('event', 'old')).toBeUndefined()
    })

    it('keeps what the server sent when it lands during the later types', async () => {
      await poolDb.replaceScope(
        WORKSPACE,
        [makeMember(), makeDatePoll({ id: 'dp-1' }), makeTaskList()],
        OLD,
        'old-cursor'
      )
      objectPool.onPoolChange((change) => {
        if (change.type === 'import' && change.objects[0]?.id === 'dp-1') {
          ws.hasSynced = true
          ws.cursors.set('workspace:ws-1', 'new-cursor')
          ws.syncedAt.set('ws-1', NEW)
        }
      })

      await poolPersistence.loadFromCache()

      expect(ws.cursors.get('workspace:ws-1')).toBe('new-cursor')
      expect(ws.syncedAt.get('ws-1')).toBe(NEW)
      expect(ws.appShown).toBe(false)
      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('taskList', makeTaskList().id)).toBeUndefined()
    })
  })

  describe('loading the cache, more', () => {
    it('[SYNC-G-303] leaves out a scope the server has sent meanwhile', async () => {
      await poolDb.replaceScope(
        Scope.personal(),
        [makeMember({ id: 'm-gone' })],
        undefined,
        'old-cursor'
      )
      await poolDb.replaceScope(WORKSPACE, [makeEvent()])
      ws.arrived.add(Scope.personal())
      ws.cursors.set('personal', 'new-cursor')

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('member', 'm-gone')).toBeUndefined()
      expect(pool.getServer('event', 'evt-1')).toBeDefined()
      expect(ws.cursors.get('personal')).toBe('new-cursor')
    })

    it('[SYNC-G-316] takes no cursor for what it loaded once another tab replaced it meanwhile', async () => {
      await poolDb.replaceScope(WORKSPACE, [makeEvent()], OLD, 'c1')
      vi.resetModules()
      const otherTab = await import('./poolDb')
      const load = poolDb.loadObjectsByType
      vi.spyOn(poolDb, 'loadObjectsByType').mockImplementation(
        async (scope, type) => {
          if (type === 'taskList' && scope === WORKSPACE) {
            await otherTab.replaceScope(WORKSPACE, [], OLD, 'c0')
          }
          return load(scope, type)
        }
      )

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('event', 'evt-1')).toBeDefined()
      expect(ws.cursors.get('workspace:ws-1')).toBeUndefined()
    })

    it('shows the cache when it can not be written, such as on a full disk', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      await poolDb.replaceScope(WORKSPACE, [makeEvent()], OLD, 'c1')
      vi.spyOn(poolDb, 'claimCopy').mockRejectedValue(new Error('full'))

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('event', 'evt-1')).toBeDefined()
      expect(ws.appShown).toBe(true)
      expect(ws.cursors.get('workspace:ws-1')).toBe('c1')
    })

    it('[SYNC-G-316] is the only tab to add to what it loaded', async () => {
      await poolDb.replaceScope(WORKSPACE, [makeEvent()], OLD, 'c1')
      const other = Scope.workspace('ws-2')
      await poolDb.replaceScope(other, [], OLD, 'c1')
      vi.resetModules()
      const newTab = await import('./poolPersistence')
      await newTab.poolPersistence.loadFromCache()

      const change = (scope: Scope) =>
        poolDb.writeObjects([], [{ scope, cursor: 'c2' }])
      expect(await change(WORKSPACE)).toEqual([WORKSPACE])
      // Not loaded, so still the other tab's
      expect(await change(other)).toEqual([])
    })

    it('leaves the copy to the tab that has it when the server was first', async () => {
      await poolDb.replaceScope(WORKSPACE, [makeEvent()], OLD, 'c1')
      ws.arrived.add(WORKSPACE)
      vi.resetModules()
      const newTab = await import('./poolPersistence')
      await newTab.poolPersistence.loadFromCache()

      expect(
        await poolDb.writeObjects([], [{ scope: WORKSPACE, cursor: 'c2' }])
      ).toEqual([])
    })

    it('[SYNC-G-319] goes on from the cache in two tabs that start at once', async () => {
      await poolDb.replaceScope(WORKSPACE, [makeEvent()], OLD, 'c1')
      const cursors: unknown[] = []
      ws.restoreScope = ({ scope, cursor }) => {
        if (scope === WORKSPACE) cursors.push(cursor)
      }
      vi.resetModules()
      const newTab = await import('./poolPersistence')

      await Promise.all([
        poolPersistence.loadFromCache(),
        newTab.poolPersistence.loadFromCache(),
      ])

      expect(cursors).toEqual(['c1', 'c1'])
    })

    async function seed() {
      const personalMember = makeMember({
        id: 'm-personal',
        workspaceId: 'ws-1',
      })
      const event = makeEvent({ id: 'e-1' })
      const taskList = makeTaskList({ id: 'tl-1' })
      await poolDb.replaceScope(
        Scope.personal(),
        [personalMember],
        undefined,
        'personal-cursor'
      )
      await poolDb.replaceScope(WORKSPACE, [event, taskList], OLD, 'ws-cursor')
      return { personalMember, event, taskList }
    }

    it('hydrates the pool from both scopes and restores what the next pull needs', async () => {
      const { personalMember, event, taskList } = await seed()

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('member', 'm-personal')).toEqual(personalMember)
      expect(pool.scopesOf('m-personal')).toEqual([Scope.personal()])
      expect(pool.getServer('event', 'e-1')).toEqual(event)
      expect(pool.getServer('taskList', 'tl-1')).toEqual(taskList)
      expect(pool.scopesOf('tl-1')).toEqual([WORKSPACE])
      expect(ws.appShown).toBe(true)
      expect(ws.syncedAt.get('ws-1')).toBe(OLD)
      expect(ws.cursors).toEqual(
        new Map([
          ['personal', 'personal-cursor'],
          ['workspace:ws-1', 'ws-cursor'],
        ])
      )
    })

    it('restores the workspace cursor when the personal scope has none', async () => {
      await poolDb.replaceScope(Scope.personal(), [makeMember({ id: 'm-1' })])
      await poolDb.replaceScope(WORKSPACE, [makeEvent()], OLD, 'ws-cursor')

      await poolPersistence.loadFromCache()

      expect(ws.cursors).toEqual(new Map([['workspace:ws-1', 'ws-cursor']]))
    })

    it('leaves the sync times alone when the cache has none', async () => {
      await store(WORKSPACE, [makeEvent()])
      await poolDb.clearAll()
      await poolDb.replaceScope(WORKSPACE, [makeEvent()])

      await poolPersistence.loadFromCache()

      expect(ws.appShown).toBe(true)
      expect(ws.syncedAt.size).toBe(0)
      expect(ws.cursors.size).toBe(0)
    })

    it('claims no cached data and restores no cursors when the cache holds no objects', async () => {
      await poolDb.replaceScope(WORKSPACE, [], OLD, 'ws-cursor')

      await poolPersistence.loadFromCache()

      expect(ws.appShown).toBe(false)
      expect(ws.cursors.size).toBe(0)
      expect(ws.syncedAt.size).toBe(0)
    })

    it('loads the shell types first', async () => {
      await poolDb.replaceScope(WORKSPACE, [
        makeDatePoll({ id: 'dp-1' }),
        makeMember({ id: 'm-1' }),
        makeWorkspace({ id: 'ws-1' }),
        makeEvent({ id: 'e-1' }),
      ])
      const order: string[] = []
      objectPool.onPoolChange((change) => {
        if (change.type === 'import') order.push(change.objects[0]!.objectType)
      })

      await poolPersistence.loadFromCache()

      expect(order).toEqual(['member', 'workspace', 'event', 'datePoll'])
    })

    it('stops when the server has synced during the shell types', async () => {
      await seed()
      objectPool.onPoolChange((change) => {
        if (change.type === 'import') ws.hasSynced = true
      })

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('member', 'm-personal')).toBeDefined()
      expect(pool.getServer('event', 'e-1')).toBeUndefined()
      expect(ws.appShown).toBe(false)
      expect(ws.cursors.size).toBe(0)
    })

    it('leaves out what is removed while it loads', async () => {
      const removed = makeEvent({ id: 'evt-removed' })
      await seed()
      await store(WORKSPACE, [removed])
      const pool = objectPool.useObjectPoolStore()
      pool.importObjects([removed], { scope: WORKSPACE })
      const load = poolDb.loadObjectsByType
      vi.spyOn(poolDb, 'loadObjectsByType').mockImplementation(
        async (scope, type) => {
          const objects = await load(scope, type)
          if (scope === WORKSPACE && type === 'event') {
            pool.remove('event', removed.id)
          }
          return objects
        }
      )

      await poolPersistence.loadFromCache()

      expect(pool.getAll('event').map(({ id }) => id)).toEqual(['e-1'])
    })

    it('[SYNC-G-303] leaves out a deletion that is accepted while it loads, but not a newer version', async () => {
      const deleted = makeEvent({ id: 'evt-deleted' })
      const reopened = makeEvent({ id: 'evt-reopened' })
      await seed()
      await store(WORKSPACE, [
        deleted,
        { ...reopened, updatedAt: '2027-01-01T00:00:00.000Z' },
      ])
      const load = poolDb.loadObjectsByType
      vi.spyOn(poolDb, 'loadObjectsByType').mockImplementation(
        async (scope, type) => {
          const objects = await load(scope, type)
          objectPool.useObjectPoolStore().acceptDeletion([
            { object: deleted, scopes: [WORKSPACE] },
            { object: reopened, scopes: [WORKSPACE] },
          ])
          return objects
        }
      )

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getAll('event').map(({ id }) => id)).toEqual([
        'e-1',
        'evt-reopened',
      ])
    })

    it("[SYNC-G-305] doesn't show what the user deleted while it loads", async () => {
      await seed()
      const event = makeEvent({ id: 'e-1' })
      const commandDb = await import('./commandDb')
      await commandDb.addCommand({
        method: 'DELETE',
        path: '/events/e-1',
        protocolVersion: PROTOCOL_VERSION,
        optimistic: {
          kind: 'destroy',
          removed: [{ object: event, scopes: [WORKSPACE] }],
          cached: true,
        },
      })

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('event', 'e-1')).toBeDefined()
      expect(pool.getAll('event')).toEqual([])
    })

    describe('with changes that wait to be sent', () => {
      const created = makeEvent({ id: 'e-new', name: 'Trip' })

      beforeEach(async () => {
        await seed()
        const commandDb = await import('./commandDb')
        const { createRef, overlayRef } =
          await import('@/stores/optimisticChanges')
        const waiting = { path: '/x', protocolVersion: PROTOCOL_VERSION }
        await commandDb.addCommand({
          ...waiting,
          method: 'POST',
          optimistic: createRef(created, [WORKSPACE]),
        })
        await commandDb.addCommand({
          ...waiting,
          method: 'PATCH',
          optimistic: overlayRef('event', 'e-1', {
            changes: { name: 'Renamed' },
          }),
        })
      })

      it('[SYNC-G-305] has them in place when the app shows', async () => {
        await poolPersistence.loadFromCache()

        const pool = objectPool.useObjectPoolStore()
        expect(ws.appShown).toBe(true)
        expect(pool.get('event', 'e-1')!.name).toBe('Renamed')
        expect(pool.get('event', 'e-new')!.name).toBe('Trip')
        expect(pool.isTemp('e-new')).toBe(true)
      })

      it.each([
        ['the server synced first', () => void (ws.hasSynced = true)],
        [
          'no workspace was selected',
          () => localStorage.removeItem(WORKSPACE_ID_STORAGE_KEY),
        ],
      ])('shows only them when %s', async (_when, setUp) => {
        setUp()

        await poolPersistence.loadFromCache()

        const pool = objectPool.useObjectPoolStore()
        expect(pool.hasPending('event', 'e-1')).toBe(true)
        expect(pool.getServer('event', 'e-1')).toBeUndefined()
        expect(ws.cursors.size).toBe(0)
        expect(ws.appShown).toBe(false)
      })

      it('[SYNC-G-106] shows nothing of them once the session ended', async () => {
        const commandDb = await import('./commandDb')
        const { countSessionEnd } = await import('./signIns')
        const read = commandDb.getPendingCommands
        vi.spyOn(commandDb, 'getPendingCommands').mockImplementation(
          async () => {
            const commands = await read()
            countSessionEnd()
            return commands
          }
        )

        await poolPersistence.loadFromCache()

        const pool = objectPool.useObjectPoolStore()
        expect(pool.hasUnconfirmedWork()).toBe(false)
      })

      it("[SYNC-G-303] takes a creation in the cache for the server's copy, whatever its time", async () => {
        await store(WORKSPACE, [{ ...created, name: 'Trip, as stored' }])

        await poolPersistence.loadFromCache()

        const pool = objectPool.useObjectPoolStore()
        expect(pool.get('event', 'e-new')!.name).toBe('Trip, as stored')
        expect(pool.isTemp('e-new')).toBe(false)
      })
    })

    it('shows the cache when the queue cannot be read', async () => {
      await seed()
      const commandDb = await import('./commandDb')
      vi.spyOn(commandDb, 'getPendingCommands').mockRejectedValue(
        new Error('Disk error')
      )

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.get('event', 'e-1')).toBeDefined()
    })

    it('shows the cache when the queue does not answer', async () => {
      await seed()
      const commandDb = await import('./commandDb')
      vi.spyOn(commandDb, 'getPendingCommands').mockReturnValue(
        new Promise(() => {})
      )

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.get('event', 'e-1')).toBeDefined()
    })

    it('[SYNC-G-201] shows a workspace cache however long ago it synced', async () => {
      const { personalMember } = await seed()
      const monthAgo = new Date(
        Date.now() - 30 * 24 * 60 * 60 * 1000
      ).toISOString()
      await poolDb.writeObjects([], [{ scope: WORKSPACE, syncedAt: monthAgo }])

      await poolPersistence.loadFromCache()

      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('event', 'e-1')).toBeDefined()
      expect(ws.appShown).toBe(true)
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toEqual([personalMember])
    })

    it('goes on without a cache when IndexedDB cannot be opened', async () => {
      vi.spyOn(indexedDB, 'open').mockImplementation(() => {
        throw new Error('blocked')
      })

      await expect(poolPersistence.loadFromCache()).resolves.toBeUndefined()
      expect(ws.appShown).toBe(false)
    })
  })

  describe('persisting the pool', () => {
    // Write timers are faked; IndexedDB's own scheduling stays real
    async function settle() {
      await vi.advanceTimersByTimeAsync(1000)
      await ticks()
    }

    async function ticks() {
      for (let i = 0; i < 50; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }

    beforeEach(async () => {
      // Changes are only added to what this page stored
      await poolDb.replaceScope(Scope.personal(), [])
      await poolDb.replaceScope(WORKSPACE, [])
      // Opened up front: settle() allows for writes, not for an upgrade
      await poolDb.loadMeta()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    function pool() {
      return objectPool.useObjectPoolStore()
    }

    function applied(scope: Scope) {
      syncEvents.emitSyncApplied({
        scope,
        confirmedMutations: [],
        reset: false,
      })
    }

    it('writes imported and set objects under their scopes, then their sync state', async () => {
      ws.syncedAt.set('ws-1', OLD)
      ws.cursors.set('workspace:ws-1', 'ws-cursor')
      ws.cursors.set('personal', 'personal-cursor')
      poolPersistence.startPersisting()
      const event = makeEvent({ id: 'e-1' })
      const member = makeMember({ id: 'm-1' })

      pool().importObjects([event], { scope: WORKSPACE })
      pool().set(member, { scope: Scope.personal() })
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        event,
      ])
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toEqual([member])
      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt).toEqual(new Map([[WORKSPACE, OLD]]))
      expect(meta.cursors).toEqual(
        new Map([
          [WORKSPACE, 'ws-cursor'],
          [Scope.personal(), 'personal-cursor'],
        ])
      )
    })

    it('keeps the stored sync time and cursor when the socket has none', async () => {
      await poolDb.writeObjects(
        [],
        [
          {
            scope: WORKSPACE,
            syncedAt: OLD,
            cursor: 'ws-cursor',
          },
        ]
      )
      poolPersistence.startPersisting()

      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt.get(WORKSPACE)).toBe(OLD)
      expect(meta.cursors.get(WORKSPACE)).toEqual('ws-cursor')
    })

    it("persists each scope's cursor even when another scope written with it has none", async () => {
      ws.cursors.set('workspace:ws-1', 'ws-cursor')
      poolPersistence.startPersisting()

      pool().importObjects([makeMember({ id: 'm-1' })], {
        scope: Scope.personal(),
      })
      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      await settle()

      expect((await poolDb.loadMeta()).cursors).toEqual(
        new Map([[WORKSPACE, 'ws-cursor']])
      )
    })

    it('[SYNC-G-601] keeps what the user deleted until the server accepts it', async () => {
      const event = makeEvent()
      const removed = [{ object: event, scopes: [WORKSPACE] }]
      const stored = () => poolDb.loadObjectsByType(WORKSPACE, 'event')
      poolPersistence.startPersisting()
      pool().importObjects([event], { scope: WORKSPACE })
      pool().hide([event])
      await settle()
      expect(await stored()).toEqual([event])

      pool().acceptDeletion(removed)
      // At once, as nothing hides it any more after a restart
      await writesDone()

      expect(await stored()).toEqual([])
    })

    it('[SYNC-G-303] keeps a version that is newer than the one the user deleted', async () => {
      const event = makeEvent()
      const newer = makeEvent({ updatedAt: '2027-01-01T00:00:00.000Z' })
      poolPersistence.startPersisting()
      pool().importObjects([event], { scope: WORKSPACE })
      pool().hide([event])
      pool().importObjects([newer], { scope: WORKSPACE })

      pool().acceptDeletion([{ object: event, scopes: [WORKSPACE] }])
      await writesDone()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        newer,
      ])
    })

    it('stores a creation once the server has sent it', async () => {
      const queued = makeEvent({ id: 'e-new' })
      const saved = { ...queued, name: 'Trip, as stored' }
      poolPersistence.startPersisting()

      pool().set(queued, { scope: WORKSPACE, isTemp: true })
      await settle()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])

      pool().importObjects([saved], { scope: WORKSPACE })
      await settle()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        saved,
      ])
    })

    it('waits for the debounce before writing', async () => {
      poolPersistence.startPersisting()

      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      await vi.advanceTimersByTimeAsync(499)

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
    })

    it('writes changes that arrive after a flush in the next one', async () => {
      poolPersistence.startPersisting()
      pool().importObjects([makeEvent({ id: 'e-1' })], { scope: WORKSPACE })
      await settle()

      pool().importObjects([makeEvent({ id: 'e-2' })], { scope: WORKSPACE })
      await settle()

      const stored = await poolDb.loadObjectsByType(WORKSPACE, 'event')
      expect(stored.map((e) => e.id).sort()).toEqual(['e-1', 'e-2'])
    })

    it('waits for idle time where the browser offers it', async () => {
      const idle: (() => void)[] = []
      vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
        idle.push(callback)
        return idle.length
      })
      poolPersistence.startPersisting()

      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      await settle()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])

      idle.forEach((callback) => callback())
      await settle()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toHaveLength(1)
    })

    it('gives the browser two seconds of idle time at most', async () => {
      const requested = vi.fn()
      vi.stubGlobal('requestIdleCallback', requested)
      poolPersistence.startPersisting()

      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      await settle()

      expect(requested).toHaveBeenCalledWith(expect.any(Function), {
        timeout: 2000,
      })
    })

    it('deletes a removed object from each scope it was in', async () => {
      const event = makeEvent({ id: 'e-1' })
      await store(WORKSPACE, [event])
      await store(Scope.personal(), [event])
      pool().importObjects([event], { scope: WORKSPACE })
      pool().importObjects([event], { scope: Scope.personal() })
      poolPersistence.startPersisting()

      pool().remove('event', 'e-1')
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
      expect(await poolDb.loadObjectsByType(Scope.personal(), 'event')).toEqual(
        []
      )
    })

    it('keeps an object removed and brought back before the flush', async () => {
      const event = makeEvent({ id: 'e-1' })
      pool().importObjects([event], { scope: WORKSPACE })
      poolPersistence.startPersisting()

      pool().remove('event', 'e-1')
      pool().importObjects([event], { scope: WORKSPACE })
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        event,
      ])
    })

    it('keeps the cache when a scope is only cleared from memory', async () => {
      const event = makeEvent({ id: 'e-1' })
      await store(WORKSPACE, [event])
      pool().importObjects([event], { scope: WORKSPACE })
      poolPersistence.startPersisting()

      pool().clearScope(WORKSPACE)
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        event,
      ])
    })

    // A quiet workspace gets no other write, and an old time would have the
    // app call its data out of date
    it('stores when a workspace last synced, also when that brought nothing', async () => {
      await poolDb.writeObjects([], [{ scope: WORKSPACE, syncedAt: OLD }])
      poolPersistence.startPersisting()
      ws.syncedAt.set('ws-1', NEW)
      ws.cursors.set('workspace:ws-1', 'new-cursor')

      applied(Scope.workspace('ws-1'))
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt.get(WORKSPACE)).toBe(NEW)
      expect(meta.cursors.get(WORKSPACE)).toBe('new-cursor')
    })

    describe('once another tab replaced what is stored', () => {
      let otherTab: typeof poolDb
      let hasFocus: boolean

      async function changeArrives(id: string, cursor: string) {
        ws.cursors.set('workspace:ws-1', cursor)
        pool().importObjects([makeEvent({ id })], { scope: WORKSPACE })
        await settle()
      }

      async function stored() {
        const events = await poolDb.loadObjectsByType(WORKSPACE, 'event')
        const { cursors } = await poolDb.loadMeta()
        return {
          ids: events.map(({ id }) => id),
          cursor: cursors.get(WORKSPACE),
        }
      }

      beforeEach(async () => {
        hasFocus = true
        vi.spyOn(document, 'hasFocus').mockImplementation(() => hasFocus)
        vi.resetModules()
        otherTab = await import('./poolDb')
        pool().importObjects([makeEvent({ id: 'e-mine' })], {
          scope: WORKSPACE,
          fromCache: true,
        })
        poolPersistence.startPersisting()
        await otherTab.replaceScope(WORKSPACE, [], OLD, 'c1')
      })

      afterEach(() => vi.restoreAllMocks())

      it('[SYNC-G-319] stores all it holds in its place, and goes on from that', async () => {
        ws.syncedAt.set('ws-1', NEW)
        await changeArrives('e-2', 'c2')

        expect(await stored()).toEqual({ ids: ['e-2', 'e-mine'], cursor: 'c2' })
        expect((await poolDb.loadMeta()).syncedAt.get(WORKSPACE)).toBe(NEW)

        const replace = vi.spyOn(poolDb, 'replaceCopy')
        await changeArrives('e-3', 'c3')
        expect(await stored()).toEqual({
          ids: ['e-2', 'e-3', 'e-mine'],
          cursor: 'c3',
        })
        expect(replace).not.toHaveBeenCalled()
      })

      it('does so when a sync brought nothing too', async () => {
        ws.cursors.set('workspace:ws-1', 'c2')
        applied(WORKSPACE)
        await settle()

        expect(await stored()).toEqual({ ids: ['e-mine'], cursor: 'c2' })
      })

      // Else the tabs would do so in turn, for every change
      it('leaves that to the tab the user is in', async () => {
        hasFocus = false
        await changeArrives('e-2', 'c2')
        expect(await stored()).toEqual({ ids: [], cursor: 'c1' })

        // The user can come to close it, so without waiting for a change
        hasFocus = true
        window.dispatchEvent(new Event('focus'))
        await writesDone()
        expect(await stored()).toEqual({ ids: ['e-2', 'e-mine'], cursor: 'c2' })
      })

      it('stores it on coming to this tab after a write failed, and tries again when that fails', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        hasFocus = false
        vi.spyOn(poolDb, 'writeObjects').mockRejectedValueOnce(
          new Error('full')
        )
        await changeArrives('e-2', 'c2')
        await changeArrives('e-3', 'c3')

        hasFocus = true
        vi.spyOn(poolDb, 'replaceCopy').mockRejectedValueOnce(new Error('full'))
        window.dispatchEvent(new Event('focus'))
        await writesDone()
        expect((await stored()).ids).toEqual([])

        window.dispatchEvent(new Event('focus'))
        await writesDone()
        expect((await stored()).ids).toEqual(['e-2', 'e-3', 'e-mine'])

        // All is stored now, so its cursor can move again
        await changeArrives('e-4', 'c4')
        expect((await stored()).cursor).toBe('c4')
        window.dispatchEvent(new Event('focus'))
        await writesDone()
        expect(poolDb.replaceCopy).toHaveBeenCalledTimes(2)
      })

      it.each([
        ['is not connected', () => (ws.state = 'connecting')],
        ['has not caught up yet', () => (ws.caughtUpScopes = [])],
      ])(
        'leaves it alone while this page %s, as it can be newer',
        async (_, set) => {
          set()
          await changeArrives('e-2', 'c2')

          expect(await stored()).toEqual({ ids: [], cursor: 'c1' })
        }
      )

      it("[SYNC-G-106] leaves it alone once the storage is another user's", async () => {
        const write = poolDb.writeObjects
        vi.spyOn(poolDb, 'writeObjects').mockImplementation(async (...args) => {
          const others = await write(...args)
          localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'someone-else')
          return others
        })
        await changeArrives('e-2', 'c2')

        expect(await stored()).toEqual({ ids: [], cursor: 'c1' })
      })

      it('[SYNC-G-316] leaves it alone while this page has the workspace in part', async () => {
        ws.cursors.clear()
        pool().importObjects([makeEvent({ id: 'e-2' })], { scope: WORKSPACE })
        await settle()

        expect(await stored()).toEqual({ ids: [], cursor: 'c1' })
      })

      it('[SYNC-G-316] leaves it alone when the user leaves the workspace', async () => {
        ws.cursors.set('workspace:ws-1', 'c2')
        pool().importObjects([makeEvent({ id: 'e-2' })], { scope: WORKSPACE })
        pool().clearScope(WORKSPACE)
        ws.cursors.clear()
        await settle()

        expect(await stored()).toEqual({ ids: [], cursor: 'c1' })
      })

      it('does not take what it did store for behind when it can not store the rest', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.spyOn(poolDb, 'replaceCopy').mockRejectedValueOnce(new Error('full'))
        ws.cursors.set('personal', 'p2')
        pool().importObjects([makeMember({ id: 'm-1' })], {
          scope: Scope.personal(),
        })
        await changeArrives('e-2', 'c2')

        ws.cursors.set('personal', 'p3')
        applied(Scope.personal())
        await settle()

        const { cursors } = await poolDb.loadMeta()
        expect(cursors.get(Scope.personal())).toBe('p3')
      })

      it('goes on writing when it can not store it', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.spyOn(poolDb, 'replaceCopy').mockRejectedValueOnce(new Error('full'))
        await changeArrives('e-2', 'c2')
        expect(warn).toHaveBeenCalledOnce()

        await changeArrives('e-3', 'c3')

        expect((await stored()).ids).toEqual(['e-2', 'e-3', 'e-mine'])
      })
    })

    it('does not write back what came from the cache', async () => {
      poolPersistence.startPersisting()

      pool().importObjects([makeEvent()], { scope: WORKSPACE, fromCache: true })
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
    })

    it.each([
      [
        'a write',
        (objects: PoolObject[]) =>
          pool().importObjects(objects, { scope: WORKSPACE }),
      ],
      [
        'a reset',
        (objects: PoolObject[]) => {
          vi.spyOn(poolDb, 'replaceScope').mockRejectedValueOnce(
            new DOMException('The disk is full', 'QuotaExceededError')
          )
          pool().replaceScope(WORKSPACE, objects)
        },
      ],
    ])(
      '[SYNC-G-316] keeps the stored cursor behind after %s that failed, until the cache is loaded or replaced',
      async (_name, change) => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        await poolDb.replaceScope(WORKSPACE, [], OLD, 'c1')
        poolPersistence.startPersisting()
        const unclonable = { ...makeEvent({ id: 'e-bad' }), oops: () => {} }
        async function storedCursor() {
          return (await poolDb.loadMeta()).cursors.get(WORKSPACE)
        }

        ws.cursors.set('workspace:ws-1', 'c2')
        change([unclonable as unknown as PoolObject])
        await settle()
        ws.cursors.set('workspace:ws-1', 'c3')
        pool().importObjects([makeEvent({ id: 'e-3' })], { scope: WORKSPACE })
        await settle()
        expect(await storedCursor()).toBe('c1')

        // Loaded again, with everything since c1 from the server
        pool().importObjects([makeEvent({ id: 'e-4' })], {
          scope: WORKSPACE,
          fromCache: true,
        })
        applied(Scope.workspace('ws-1'))
        await settle()
        expect(await storedCursor()).toBe('c3')
      }
    )

    it('[SYNC-G-316] stores the cursor again once a reset after a failed write is stored', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      poolPersistence.startPersisting()
      const unclonable = { ...makeEvent({ id: 'e-bad' }), oops: () => {} }
      pool().importObjects([unclonable as unknown as PoolObject], {
        scope: WORKSPACE,
      })
      await settle()

      ws.cursors.set('workspace:ws-1', 'c2')
      pool().replaceScope(WORKSPACE, [makeEvent()])
      await settle()
      ws.cursors.set('workspace:ws-1', 'c3')
      applied(Scope.workspace('ws-1'))
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.cursors.get(WORKSPACE)).toBe('c3')
    })

    it('[SYNC-G-701] leaves nothing of a workspace lost while it was being written', async () => {
      poolPersistence.startPersisting()
      ws.syncedAt.set('ws-1', NEW)
      ws.cursors.set('workspace:ws-1', 'c1')
      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      pool().clearScope(Scope.workspace('ws-2'))

      pool().forgetScope(WORKSPACE)
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt.size).toBe(0)
      expect(meta.cursors.size).toBe(0)
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
    })

    it('stores what is buffered at once when a workspace is set aside', async () => {
      ws.cursors.set('workspace:ws-1', 'c1')
      poolPersistence.startPersisting()
      pool().importObjects([makeEvent()], { scope: WORKSPACE })

      pool().clearScope(WORKSPACE)
      ws.cursors.delete('workspace:ws-1')
      await ticks()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toHaveLength(1)
      const meta = await poolDb.loadMeta()
      expect(meta.cursors.get(WORKSPACE)).toBe('c1')
    })

    it('replaces a scope with its sync times and cursor, dropping what was buffered for it', async () => {
      await store(WORKSPACE, [makeEvent({ id: 'e-stale' })])
      ws.syncedAt.set('ws-1', OLD)
      ws.cursors.set('workspace:ws-1', 'ws-cursor')
      const kept = makeEvent({ id: 'e-kept' })
      pool().importObjects([makeEvent({ id: 'e-gone' })], { scope: WORKSPACE })
      poolPersistence.startPersisting()
      pool().remove('event', 'e-gone')
      pool().importObjects([makeEvent({ id: 'e-dropped' })], {
        scope: WORKSPACE,
      })
      pool().importObjects([makeMember({ id: 'm-other' })], {
        scope: Scope.personal(),
      })

      pool().replaceScope(WORKSPACE, [kept])
      // The second flush writes what the replace re-buffered
      await settle()
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([kept])
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toHaveLength(1)
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'member')).toEqual([])
      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt.get(WORKSPACE)).toBe(OLD)
      expect(meta.cursors.get(WORKSPACE)).toEqual('ws-cursor')
    })

    it("drops a removal buffered before a replace that brings the object back, but not other scopes' removals", async () => {
      const event = makeEvent({ id: 'e-1' })
      const member = makeMember({ id: 'm-1' })
      await store(WORKSPACE, [event])
      await store(Scope.personal(), [member])
      pool().importObjects([event], { scope: WORKSPACE })
      pool().importObjects([member], { scope: Scope.personal() })
      poolPersistence.startPersisting()
      pool().remove('event', 'e-1')
      pool().remove('member', 'm-1')

      pool().replaceScope(WORKSPACE, [event])
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        event,
      ])
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toEqual([])
    })

    it("re-buffers only the replaced scope's own saves", async () => {
      poolPersistence.startPersisting()
      pool().importObjects([makeMember({ id: 'm-1' })], {
        scope: Scope.personal(),
      })

      pool().replaceScope(WORKSPACE, [makeEvent()])
      await settle()
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'member')).toEqual([])
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toHaveLength(1)
    })

    it('logs a replace it cannot store and keeps writing', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      poolPersistence.startPersisting()
      const unclonable = { ...makeEvent({ id: 'e-bad' }), oops: () => {} }

      pool().replaceScope(WORKSPACE, [unclonable as unknown as PoolObject])
      await settle()
      pool().importObjects([makeMember({ id: 'm-1' })], {
        scope: Scope.personal(),
      })
      await settle()

      expect(warn).toHaveBeenCalledWith(
        'Failed to replace scope in IndexedDB',
        expect.anything()
      )
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toHaveLength(1)
    })

    it('replaces the personal scope without workspace sync times', async () => {
      ws.syncedAt.set('ws-1', OLD)
      poolPersistence.startPersisting()

      pool().replaceScope(Scope.personal(), [makeMember({ id: 'm-1' })])
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.syncedAt.size).toBe(0)
      expect(
        await poolDb.loadObjectsByType(Scope.personal(), 'member')
      ).toHaveLength(1)
    })

    it("writes the pool's newer copy of an object buffered before a replace", async () => {
      pool().importObjects([makeEvent({ id: 'e-removed' })], {
        scope: WORKSPACE,
      })
      poolPersistence.startPersisting()
      const older = makeEvent({ id: 'e-1', name: 'older', updatedAt: OLD })
      const newer = makeEvent({ id: 'e-1', name: 'newer', updatedAt: NEW })
      // A removal and a save buffered first; the saved one is gone from the
      // pool after the replace
      pool().remove('event', 'e-removed')
      pool().importObjects([makeEvent({ id: 'e-gone' })], { scope: WORKSPACE })
      // In two scopes, so it survives the replace's clear of one of them
      pool().importObjects([newer], { scope: WORKSPACE })
      pool().importObjects([newer], { scope: Scope.personal() })

      pool().replaceScope(WORKSPACE, [older])
      await settle()
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([
        newer,
      ])
    })

    it('flushes at once when the page is hidden, and not while it is visible', async () => {
      poolPersistence.startPersisting()
      pool().importObjects([makeEvent()], { scope: WORKSPACE })

      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      })
      window.dispatchEvent(new Event('pagehide'))
      await ticks()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])

      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        configurable: true,
      })
      window.dispatchEvent(new Event('pagehide'))
      await ticks()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toHaveLength(1)
    })

    it('writes nothing after it is stopped', async () => {
      poolPersistence.startPersisting()
      pool().importObjects([makeEvent({ id: 'e-1' })], { scope: WORKSPACE })
      pool().importObjects([makeEvent({ id: 'e-2' })], { scope: WORKSPACE })

      poolPersistence.stopPersisting()
      pool().importObjects([makeEvent({ id: 'e-3' })], { scope: WORKSPACE })
      Object.defineProperty(document, 'visibilityState', {
        value: 'hidden',
        configurable: true,
      })
      document.dispatchEvent(new Event('visibilitychange'))
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
    })

    it('drops the writes that wait for their turn when it is stopped', async () => {
      poolPersistence.startPersisting()
      ws.cursors.set('workspace:ws-1', 'c1')
      applied(Scope.workspace('ws-1'))
      pool().replaceScope(WORKSPACE, [makeEvent({ id: 'e-1' })])
      pool().replaceScope(Scope.workspace('ws-2'), [makeEvent({ id: 'e-2' })])

      poolPersistence.stopPersisting()
      applied(Scope.workspace('ws-1'))
      poolPersistence.startPersisting()
      await settle()
      pool().clearScope(Scope.workspace('ws-3'))
      await settle()

      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])
      expect((await poolDb.loadMeta()).cursors.size).toBe(0)
    })

    it('[SYNC-G-106] keeps nothing of a reset that ends after it is stopped for the next start', async () => {
      poolPersistence.startPersisting()
      pool().importObjects([makeEvent({ id: 'e-1' })], { scope: WORKSPACE })
      pool().replaceScope(WORKSPACE, [makeEvent({ id: 'e-1' })])
      // Until the reset is on its way to the database
      for (let i = 0; i < 3; i++) await Promise.resolve()

      poolPersistence.stopPersisting()
      const write = vi.spyOn(poolDb, 'writeObjects')
      await ticks()
      poolPersistence.startPersisting()
      await settle()

      expect(write.mock.calls.flatMap(([writes]) => writes)).toEqual([])
    })

    it('[SYNC-G-804] keeps no cursor of a scope that has to load whole, but does know it was whole', async () => {
      poolPersistence.startPersisting()
      ws.cursors.set('workspace:ws-1', 'c1')
      ws.syncedAt.set('ws-1', NEW)
      pool().importObjects([makeEvent()], { scope: WORKSPACE })
      pool().clearScope(Scope.workspace('ws-2'))

      ws.cursors.delete('workspace:ws-1')
      syncEvents.emitCursorDropped(Scope.workspace('ws-1'))
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.cursors.get(WORKSPACE)).toEqual(null)
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toHaveLength(1)
    })

    it('does not take a part of a scope for the whole when it has to load whole', async () => {
      poolPersistence.startPersisting()
      pool().replaceScope(WORKSPACE, [makeEvent()])

      syncEvents.emitCursorDropped(Scope.workspace('ws-1'))
      await settle()

      const meta = await poolDb.loadMeta()
      expect(meta.cursors.get(WORKSPACE)).toBeUndefined()
    })

    it('starts once however often it is started, and writes again after a restart', async () => {
      poolPersistence.stopPersisting()
      poolPersistence.startPersisting()
      poolPersistence.startPersisting()
      pool().importObjects([makeEvent({ id: 'e-1' })], { scope: WORKSPACE })
      poolPersistence.stopPersisting()
      pool().importObjects([makeEvent({ id: 'e-2' })], { scope: WORKSPACE })
      await settle()
      expect(await poolDb.loadObjectsByType(WORKSPACE, 'event')).toEqual([])

      poolPersistence.startPersisting()
      pool().importObjects([makeEvent({ id: 'e-3' })], { scope: WORKSPACE })
      await settle()

      const stored = await poolDb.loadObjectsByType(WORKSPACE, 'event')
      expect(stored.map((e) => e.id)).toEqual(['e-3'])
    })

    it('keeps writing after a write fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      poolPersistence.startPersisting()
      const unclonable = { ...makeEvent({ id: 'e-bad' }), oops: () => {} }

      pool().importObjects([unclonable as unknown as PoolObject], {
        scope: WORKSPACE,
      })
      await settle()
      pool().importObjects([makeEvent({ id: 'e-good' })], { scope: WORKSPACE })
      await settle()

      const stored = await poolDb.loadObjectsByType(WORKSPACE, 'event')
      expect(stored.map((e) => e.id)).toEqual(['e-good'])
      expect(warn).toHaveBeenCalled()
    })
  })
})
