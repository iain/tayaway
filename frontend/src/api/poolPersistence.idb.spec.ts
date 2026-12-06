import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from './scope'
import { WORKSPACE_ID_STORAGE_KEY } from '@/stores/workspace'
import {
  makeDatePoll,
  makeEvent,
  makeMember,
  makeTaskList,
} from '@/test/factories'

// What poolPersistence asks of the socket store, kept in plain maps
interface FakeSocketStore {
  hasSynced: boolean
  hasCachedData: boolean
  syncedAt: Map<string, string>
  fullSyncedAt: Map<string, string>
  cursors: Map<string, string>
  getSyncedAt(workspaceId: string): string | undefined
  getFullSyncedAt(workspaceId: string): string | undefined
  restoreSyncTimestamp(workspaceId: string, at: string): void
  restoreFullSyncTimestamp(workspaceId: string, at: string): void
  serverScopeOf(scope: Scope): string
  getCursor(serverScope: string): string | undefined
  restoreCursor(serverScope: string, cursor: string): void
}

function fakeSocketStore(): FakeSocketStore {
  return {
    hasSynced: false,
    hasCachedData: false,
    syncedAt: new Map(),
    fullSyncedAt: new Map(),
    cursors: new Map(),
    getSyncedAt(id) {
      return this.syncedAt.get(id)
    },
    getFullSyncedAt(id) {
      return this.fullSyncedAt.get(id)
    },
    restoreSyncTimestamp(id, at) {
      this.syncedAt.set(id, at)
    },
    restoreFullSyncTimestamp(id, at) {
      this.fullSyncedAt.set(id, at)
    },
    serverScopeOf(scope) {
      const wsId = Scope.workspaceId(scope)
      if (wsId) {
        return `workspace:${wsId}`
      } else {
        return 'user:u-1'
      }
    },
    getCursor(serverScope) {
      return this.cursors.get(serverScope)
    },
    restoreCursor(serverScope, cursor) {
      this.cursors.set(serverScope, cursor)
    },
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
  let ws: FakeSocketStore

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.resetModules()
    poolDb = await import('./poolDb')
    poolPersistence = (await import('./poolPersistence')).poolPersistence
    objectPool = await import('@/stores/objectPool')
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
    it('keeps what the server sent when it lands during the later types', async () => {
      await poolDb.replaceScope(
        WORKSPACE,
        [makeMember(), makeDatePoll({ id: 'dp-1' }), makeTaskList()],
        OLD,
        OLD,
        { serverScope: 'workspace:ws-1', cursor: 'old-cursor' }
      )
      objectPool.onPoolChange((change) => {
        if (change.type === 'import' && change.objects[0]?.id === 'dp-1') {
          ws.hasSynced = true
          ws.cursors.set('workspace:ws-1', 'new-cursor')
          ws.syncedAt.set('ws-1', NEW)
          ws.fullSyncedAt.set('ws-1', NEW)
        }
      })

      await poolPersistence.loadFromCache()

      expect(ws.cursors.get('workspace:ws-1')).toBe('new-cursor')
      expect(ws.syncedAt.get('ws-1')).toBe(NEW)
      expect(ws.fullSyncedAt.get('ws-1')).toBe(NEW)
      expect(ws.hasCachedData).toBe(false)
      const pool = objectPool.useObjectPoolStore()
      expect(pool.getServer('taskList', makeTaskList().id)).toBeUndefined()
    })
  })

  void makeEvent
})
