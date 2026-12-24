// Switching workspaces with the real stores and a real cache database: the
// pull from the server and the load from the cache must end in the state the
// server has, whichever is first (SYNC-G-320).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import {
  makeMember,
  makeTaskItem,
  makeTaskList,
  makeWorkspace,
} from '@/test/factories'
import type { PoolObject } from '@/types/pool'

vi.mock('@/api/client', () => ({
  rawApi: {
    post: vi.fn(async () => ({ data: { ticket: 'ticket' }, status: 200 })),
  },
}))

vi.mock('./auth', () => ({
  useAuthStore: () => ({ isAuthenticated: true, currentUserId: 'user-1' }),
}))

vi.mock('./commandQueue', () => ({
  useCommandQueueStore: () => ({
    processQueue: vi.fn(),
    reportBacklog: vi.fn(async () => {}),
  }),
}))

const A = 'workspace:ws-a'
const B = 'workspace:ws-b'
const PERSONAL = 'user:user-1'

type Change = { object?: PoolObject; deleted?: PoolObject }

// Keeps the changes to each scope and answers pulls as the real server does.
// A cursor is the number of changes it includes.
class FakeServer {
  private log = new Map<string, Change[]>()
  private socket: WebSocket | null = null
  private followed = new Set<string>()
  readonly pulls: { scope: string; cursor: string | null }[] = []
  // Answers wait here while held
  held: (() => void)[] | null = null

  // As when the connection is lost without the client knowing yet
  stopAnswering(): void {
    this.held = []
  }

  release(): void {
    const answers = this.held ?? []
    this.held = null
    answers.forEach((answer) => answer())
  }

  put(scope: string, object: PoolObject): void {
    this.change(scope, { object })
  }

  remove(scope: string, deleted: PoolObject): void {
    this.change(scope, { deleted })
  }

  connect(socket: WebSocket): void {
    this.socket = socket
    this.followed.clear()
    this.say({
      type: 'authenticated',
      userId: 'user-1',
      workspaceIds: ['ws-a', 'ws-b'],
    })
  }

  receive(raw: string): void {
    const message = JSON.parse(raw)
    if (message.type === 'pull') {
      this.pulls.push({ scope: message.scope, cursor: message.cursor })
      this.followed.add(message.scope)
      this.answer(message.scope, message.cursor, message.requestId)
    } else if (message.type === 'unfollow') {
      this.followed.delete(message.scope)
    }
  }

  private change(scope: string, change: Change): void {
    const changes = this.log.get(scope) ?? []
    const before = String(changes.length)
    this.log.set(scope, [...changes, change])
    if (this.followed.has(scope)) {
      this.answer(scope, before)
    }
  }

  private answer(
    scope: string,
    cursor: string | null,
    requestId?: string
  ): void {
    const changes = this.log.get(scope) ?? []
    const news = changes.slice(Number(cursor ?? 0))
    const latest = new Map<string, Change>()
    for (const change of news) {
      latest.set((change.object ?? change.deleted)!.id, change)
    }
    const message = {
      type: 'sync',
      scope,
      from: cursor,
      to: String(changes.length),
      requestId,
      reset: cursor === null,
      syncedAt: new Date().toISOString(),
      objects: [...latest.values()].flatMap((c) => c.object ?? []),
      deleted:
        cursor === null
          ? []
          : [...latest.values()].flatMap((c) => c.deleted ?? []),
    }
    if (this.held) {
      this.held.push(() => this.say(message))
    } else {
      this.say(message)
    }
  }

  private say(message: object): void {
    const data = JSON.stringify(message)
    this.socket?.onmessage?.({ data } as MessageEvent)
  }
}

function later(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('switching workspaces', () => {
  const list = makeTaskList({ id: 'list-a', workspaceId: 'ws-a' })
  const item = makeTaskItem({ id: 'item-a', taskListId: 'list-a' })
  let server: FakeServer
  let pool: ReturnType<(typeof import('./objectPool'))['useObjectPoolStore']>
  let socket: ReturnType<(typeof import('./websocket'))['useWebSocketStore']>
  let workspaces: ReturnType<
    (typeof import('./workspace'))['useWorkspaceStore']
  >
  let poolDb: typeof import('@/api/poolDb')
  let persistence: typeof import('@/api/poolPersistence').poolPersistence

  async function start(): Promise<void> {
    vi.resetModules()
    setActivePinia(createPinia())
    pool = (await import('./objectPool')).useObjectPoolStore()
    socket = (await import('./websocket')).useWebSocketStore()
    workspaces = (await import('./workspace')).useWorkspaceStore()
    poolDb = await import('@/api/poolDb')
    persistence = (await import('@/api/poolPersistence')).poolPersistence
    await persistence.loadFromCache()
    workspaces.restoreFromCache()
    persistence.startPersisting()
    await socket.connect()
    await vi.waitFor(() => expect(socket.hasSynced).toBe(true))
  }

  // Leaving the app stores what is buffered
  async function store(): Promise<void> {
    const visible = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden')
    window.dispatchEvent(new Event('pagehide'))
    visible.mockRestore()
    await later(20)
  }

  // Long enough for a load of the cache, with a pause for every type
  async function settle(): Promise<void> {
    await later(150)
  }

  async function cached(id: string): Promise<boolean> {
    const rows = await poolDb.loadObjectsByType(
      Scope.workspace('ws-a'),
      id.startsWith('list') ? 'taskList' : 'taskItem'
    )
    return rows.some((row) => row.id === id)
  }

  beforeEach(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-1')
    server = new FakeServer()
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1
        readyState = 1
        onmessage = null
        constructor() {
          setTimeout(() => server.connect(this as unknown as WebSocket))
        }
        send(raw: string) {
          server.receive(raw)
        }
        close() {}
      }
    )
    const first = makeWorkspace({ id: 'ws-a', name: 'A' })
    const second = makeWorkspace({ id: 'ws-b', name: 'B' })
    server.put(PERSONAL, first)
    server.put(PERSONAL, second)
    server.put(A, first)
    server.put(A, list)
    server.put(A, item)
    server.put(B, second)
    await start()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    persistence.stopPersisting()
    socket.disconnect()
    // A load from the cache ends at its next step; still running, it would
    // work on the next test's stores
    await later(20)
    localStorage.clear()
    sessionStorage.clear()
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-303] [SYNC-G-320] does not bring back what was deleted while another workspace was open', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    server.remove(A, list)
    server.remove(A, item)

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(pool.get('taskItem', 'item-a')).toBeUndefined()
    await store()
    await vi.waitFor(async () => {
      expect(await cached('list-a')).toBe(false)
      expect(await cached('item-a')).toBe(false)
    })
  })

  it('[SYNC-G-316] [SYNC-G-320] shows what arrived just before leaving, when coming straight back', async () => {
    await store()
    server.put(A, makeTaskList({ id: 'list-new', workspaceId: 'ws-a' }))

    await workspaces.switchWorkspace('ws-b')
    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-new')).toBeDefined()
    expect(pool.get('taskList', 'list-a')).toBeDefined()
  })

  it('[SYNC-G-201] shows what arrived just before leaving, also when offline on the way back', async () => {
    await store()
    server.put(A, makeTaskList({ id: 'list-new', workspaceId: 'ws-a' }))
    server.stopAnswering()

    await workspaces.switchWorkspace('ws-b')
    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-new')).toBeDefined()
    expect(pool.get('taskList', 'list-a')).toBeDefined()
  })

  it('[SYNC-G-319] asks only for what changed since, on the way back', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    server.pulls.length = 0

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(server.pulls).toEqual([{ scope: A, cursor: '3' }])
  })

  it('[SYNC-G-320] ends in the workspace the user went to last, with its data only', async () => {
    await store()

    void workspaces.switchWorkspace('ws-b')
    void workspaces.switchWorkspace('ws-a')
    void workspaces.switchWorkspace('ws-b')
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(socket.isComplete(B)).toBe(true)
    expect(socket.isComplete(A)).toBe(false)
  })

  it('[SYNC-G-320] ignores an answer for the workspace the user has left', async () => {
    await store()
    server.put(A, makeTaskList({ id: 'list-new', workspaceId: 'ws-a' }))
    server.held = []
    socket.pullScope(A)

    await workspaces.switchWorkspace('ws-b')
    server.release()
    await settle()

    expect(pool.get('taskList', 'list-new')).toBeUndefined()
    expect(server.pulls.filter(({ scope }) => scope === A).at(-1)).toEqual({
      scope: A,
      cursor: '4',
    })
  })

  it('[SYNC-G-702] loads the workspace whole when the role changed while another was open', async () => {
    const me = makeMember({
      id: 'me-a',
      userId: 'user-1',
      workspaceId: 'ws-a',
      role: 'member',
    })
    server.put(PERSONAL, me)
    server.put(A, me)
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    const promoted = {
      ...me,
      role: 'admin' as const,
      updatedAt: '2026-02-01T00:00:00.000Z',
    }
    server.put(A, promoted)
    server.put(PERSONAL, promoted)
    server.pulls.length = 0

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(server.pulls).toEqual([{ scope: A, cursor: null }])
  })

  it('[SYNC-G-804] loads the workspace whole when a repair comes while it opens', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    server.pulls.length = 0

    await workspaces.switchWorkspace('ws-a')
    socket.rebuildFromServer()
    await settle()

    expect(server.pulls.filter(({ scope }) => scope === A)).toEqual([
      { scope: A, cursor: null },
    ])
  })

  it('[SYNC-G-1009] tells a link that waits for the workspace, whether it opens or is left', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()

    await workspaces.switchWorkspace('ws-a')
    await socket.catchUp(A)
    expect(socket.isComplete(A)).toBe(true)

    await workspaces.switchWorkspace('ws-b')
    const caughtUp = socket.catchUp(B)
    await workspaces.switchWorkspace('ws-a')
    await caughtUp
  })

  it('[SYNC-G-320] opens the workspace from the server when the cache is stuck', async () => {
    await workspaces.switchWorkspace('ws-b')
    await settle()
    vi.spyOn(poolDb, 'loadMeta').mockReturnValue(new Promise(() => {}))
    vi.useFakeTimers()

    await workspaces.switchWorkspace('ws-a')
    await vi.advanceTimersByTimeAsync(5_000)

    expect(pool.get('taskList', 'list-a')).toBeDefined()
    expect(socket.isComplete(A)).toBe(true)
  })

  it('[SYNC-G-205] shows a workspace as loading until its data is back', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    server.stopAnswering()

    await workspaces.switchWorkspace('ws-a')
    expect(socket.isComplete(A, 'taskList')).toBe(false)

    await settle()
    expect(socket.isComplete(A, 'taskList')).toBe(true)
  })
})
