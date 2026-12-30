// Every workspace of the user is loaded and kept in sync, whichever one is
// showing, with the real stores and a real cache database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import { FakeServer } from '@/test/fakeServer'
import { makeTaskList, makeWorkspace } from '@/test/factories'

const { change } = vi.hoisted(() => ({ change: vi.fn() }))
vi.mock('@/api/client', () => ({
  rawApi: {
    post: vi.fn(async (path: string) => {
      if (path.includes('ticket')) {
        return { data: { ticket: 'ticket' }, status: 200 }
      } else {
        return change()
      }
    }),
    put: change,
    delete: change,
  },
}))

vi.mock('./auth', () => ({
  useAuthStore: () => ({ isAuthenticated: true, currentUserId: 'user-1' }),
}))

const A = Scope.workspace('ws-a')
const B = Scope.workspace('ws-b')
const C = Scope.workspace('ws-c')

describe('every workspace of the user', () => {
  let server: FakeServer
  let pool: ReturnType<(typeof import('./objectPool'))['useObjectPoolStore']>
  let socket: ReturnType<(typeof import('./websocket'))['useWebSocketStore']>
  let workspaces: ReturnType<
    (typeof import('./workspace'))['useWorkspaceStore']
  >
  let queue: ReturnType<
    (typeof import('./commandQueue'))['useCommandQueueStore']
  >
  let persistence: typeof import('@/api/poolPersistence').poolPersistence
  let online: boolean

  // As the app starts, with new stores
  async function start(): Promise<void> {
    vi.resetModules()
    setActivePinia(createPinia())
    pool = (await import('./objectPool')).useObjectPoolStore()
    socket = (await import('./websocket')).useWebSocketStore()
    workspaces = (await import('./workspace')).useWorkspaceStore()
    queue = (await import('./commandQueue')).useCommandQueueStore()
    persistence = (await import('@/api/poolPersistence')).poolPersistence
    const { startSync } = await import('@/api/startSync')
    await startSync()
  }

  function stop(): void {
    persistence.stopPersisting()
    socket.disconnect()
    queue.$reset()
  }

  // Leaving the app stores what is buffered
  async function restart(): Promise<void> {
    const visible = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden')
    window.dispatchEvent(new Event('pagehide'))
    visible.mockRestore()
    await new Promise((resolve) => setTimeout(resolve, 50))
    stop()
    await start()
  }

  async function untilLoaded(...scopes: Scope[]): Promise<void> {
    await vi.waitFor(() => {
      for (const scope of scopes) {
        expect(socket.isComplete(scope)).toBe(true)
      }
    })
  }

  beforeEach(async () => {
    online = true
    change.mockReset()
    vi.stubGlobal('indexedDB', new IDBFactory())
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-1')
    localStorage.setItem('current_workspace_id', 'ws-a')
    server = new FakeServer()
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1
        readyState = 1
        onmessage = null
        constructor() {
          setTimeout(() => {
            if (online) server.connect(this as unknown as WebSocket)
          })
        }
        send(raw: string) {
          if (online) server.receive(raw)
        }
        close() {}
      }
    )
    for (const id of ['ws-a', 'ws-b']) {
      const workspace = makeWorkspace({ id, name: id })
      server.put('user:user-1', workspace)
      server.put(Scope.workspace(id), workspace)
      server.put(
        Scope.workspace(id),
        makeTaskList({ id: `list-of-${id}`, workspaceId: id })
      )
    }
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    stop()
    await new Promise((resolve) => setTimeout(resolve, 20))
    localStorage.clear()
    sessionStorage.clear()
    vi.unstubAllGlobals()
  })

  it('loads them all, the current one first', async () => {
    await start()
    await untilLoaded(A, B)

    expect(pool.get('taskList', 'list-of-ws-a')).toBeDefined()
    expect(pool.get('taskList', 'list-of-ws-b')).toBeDefined()
    expect(server.pulls.map(({ scope }) => scope)).toEqual([
      'user:user-1',
      A,
      B,
    ])
  })

  it('hears of a change in one that is not showing', async () => {
    await start()
    await untilLoaded(A, B)

    server.put(B, makeTaskList({ id: 'list-new', workspaceId: 'ws-b' }))

    expect(pool.get('taskList', 'list-new')).toBeDefined()
  })

  it('takes nothing from memory on a switch, and asks for nothing', async () => {
    await start()
    await untilLoaded(A, B)
    server.pulls.length = 0

    await workspaces.switchWorkspace('ws-b')

    expect(pool.get('taskList', 'list-of-ws-a')).toBeDefined()
    expect(socket.hasSynced).toBe(true)
    expect(server.pulls).toEqual([])
  })

  it('[SYNC-G-201] shows them all from the cache when starting offline', async () => {
    await start()
    await untilLoaded(A, B)
    online = false
    await restart()
    await untilLoaded(A, B)

    expect(pool.get('taskList', 'list-of-ws-b')).toBeDefined()
    expect(socket.hasSynced).toBe(false)
  })

  it('[SYNC-G-319] asks each only for what changed since the last start', async () => {
    await start()
    await untilLoaded(A, B)
    await restart()
    await vi.waitFor(() => expect(socket.caughtUpScopes).toContain(B))

    expect(server.pulls.filter(({ scope }) => scope === B)).toEqual([
      { scope: B, cursor: null },
      { scope: B, cursor: '2' },
    ])
  })

  it('[SYNC-G-101] shows a change that waits to be sent in one that is not showing', async () => {
    await start()
    await untilLoaded(A, B)
    change.mockRejectedValue({ status: 503, message: 'Down' })
    await workspaces.switchWorkspace('ws-b')
    const { useTaskListsStore } = await import('./taskLists')
    await useTaskListsStore().updateTaskList('list-of-ws-b', 'Renamed')
    await workspaces.switchWorkspace('ws-a')

    await restart()
    await untilLoaded(A, B)

    expect(workspaces.currentWorkspaceId).toBe('ws-a')
    expect(pool.get('taskList', 'list-of-ws-b')?.name).toBe('Renamed')
  })

  it('[SYNC-G-206] is synced per workspace', async () => {
    await start()
    await untilLoaded(A, B)
    server.workspaceIds = ['ws-a', 'ws-b', 'ws-c']
    server.stopAnswering()
    server.reconnect()

    await workspaces.switchWorkspace('ws-c')
    expect(socket.hasSynced).toBe(false)

    await workspaces.switchWorkspace('ws-b')
    expect(socket.hasSynced).toBe(true)
  })

  it('[SYNC-G-704] loads one the user is added to', async () => {
    await start()
    await untilLoaded(A, B)
    const club = makeWorkspace({ id: 'ws-c', name: 'Club' })
    server.put(C, club)
    server.put(C, makeTaskList({ id: 'list-of-ws-c', workspaceId: 'ws-c' }))

    server.put('user:user-1', club)
    await untilLoaded(C)

    expect(pool.get('taskList', 'list-of-ws-c')).toBeDefined()
    expect(workspaces.currentWorkspaceId).toBe('ws-a')
  })

  it('[SYNC-G-701] drops one the user was taken out of while offline', async () => {
    await start()
    await untilLoaded(A, B)

    server.workspaceIds = ['ws-a']
    server.reconnect()

    expect(pool.get('taskList', 'list-of-ws-b')).toBeUndefined()
    expect(socket.follows(B)).toBe(false)
    expect(pool.get('taskList', 'list-of-ws-a')).toBeDefined()
  })

  it('loads the one the user goes to before the others that wait', async () => {
    for (const id of ['ws-c', 'ws-d']) {
      const workspace = makeWorkspace({ id, name: id })
      server.put('user:user-1', workspace)
      server.put(Scope.workspace(id), workspace)
    }
    server.workspaceIds = ['ws-a', 'ws-b', 'ws-c', 'ws-d']
    await start()
    // Before the cache of the first that waits has been read
    await vi.waitFor(() => expect(socket.follows(B)).toBe(true), {
      interval: 1,
    })

    await workspaces.switchWorkspace('ws-d')
    await untilLoaded(B, C, Scope.workspace('ws-d'))

    const pulled = server.pulls.map(({ scope }) => scope)
    expect(pulled.indexOf('workspace:ws-d')).toBeLessThan(pulled.indexOf(C))
    expect(new Set(pulled).size).toBe(pulled.length)
  })
})
