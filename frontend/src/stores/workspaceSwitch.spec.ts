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

// How the server answers a change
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
const PERSONAL = Scope.personal()

type Change = { object?: PoolObject; deleted?: PoolObject }

// Keeps the changes to each scope and answers pulls as the real server does.
// A cursor is the number of changes it includes.
class FakeServer {
  private log = new Map<string, Change[]>()
  private socket: WebSocket | null = null
  private followed = new Set<string>()
  readonly pulls: { scope: string; cursor: string | null }[] = []
  // Scopes a checksum was asked for
  readonly verified: string[] = []
  workspaceIds = ['ws-a', 'ws-b']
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

  reconnect(): void {
    this.connect(this.socket!)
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
      workspaceIds: this.workspaceIds,
    })
  }

  receive(raw: string): void {
    const message = JSON.parse(raw)
    if (message.type === 'pull') {
      this.pulls.push({ scope: message.scope, cursor: message.cursor })
      if (message.verify) this.verified.push(message.scope)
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

  // A message from outside the log, such as one part of a first load
  send(message: object): void {
    this.say({ type: 'sync', objects: [], deleted: [], ...message })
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
  const me = makeMember({ id: 'me-a', userId: 'user-1', workspaceId: 'ws-a' })
  const meInB = makeMember({
    id: 'me-b',
    userId: 'user-1',
    workspaceId: 'ws-b',
    role: 'owner',
  })
  const colleague = makeMember({
    id: 'colleague-a',
    userId: 'user-2',
    workspaceId: 'ws-a',
    role: 'admin',
  })
  let server: FakeServer
  let pool: ReturnType<(typeof import('./objectPool'))['useObjectPoolStore']>
  let socket: ReturnType<(typeof import('./websocket'))['useWebSocketStore']>
  let workspaces: ReturnType<
    (typeof import('./workspace'))['useWorkspaceStore']
  >
  let queue: ReturnType<
    (typeof import('./commandQueue'))['useCommandQueueStore']
  >
  let taskLists: ReturnType<(typeof import('./taskLists'))['useTaskListsStore']>
  let poolDb: typeof import('@/api/poolDb')
  let persistence: typeof import('@/api/poolPersistence').poolPersistence

  async function start(): Promise<void> {
    vi.resetModules()
    setActivePinia(createPinia())
    pool = (await import('./objectPool')).useObjectPoolStore()
    socket = (await import('./websocket')).useWebSocketStore()
    workspaces = (await import('./workspace')).useWorkspaceStore()
    queue = (await import('./commandQueue')).useCommandQueueStore()
    taskLists = (await import('./taskLists')).useTaskListsStore()
    poolDb = await import('@/api/poolDb')
    persistence = (await import('@/api/poolPersistence')).poolPersistence
    await persistence.loadFromCache()
    workspaces.restoreFromCache()
    persistence.startPersisting()
    await socket.connect()
    await vi.waitFor(() => expect(socket.hasSynced).toBe(true))
  }

  async function restart(): Promise<void> {
    stop()
    await start()
  }

  function stop(): void {
    persistence.stopPersisting()
    socket.disconnect()
    // Else its retry finds the stores of the next start
    queue.$reset()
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

  async function cached(id: string): Promise<PoolObject | undefined> {
    const rows = await poolDb.loadObjectsByType(
      Scope.workspace('ws-a'),
      id.startsWith('list') ? 'taskList' : 'taskItem'
    )
    return rows.find((row) => row.id === id)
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
    server.put('user:user-1', first)
    server.put('user:user-1', second)
    server.put('user:user-1', meInB)
    server.put('user:user-1', me)
    server.put(A, first)
    server.put(A, colleague)
    server.put(A, me)
    server.put(A, list)
    server.put(A, item)
    server.put(B, second)
    server.put(B, meInB)
    await start()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    stop()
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
      expect(await cached('list-a')).toBeUndefined()
      expect(await cached('item-a')).toBeUndefined()
    })
  })

  describe('with changes that wait to be sent', () => {
    // One of each kind, made in A while nothing gets through
    async function changeOffline(): Promise<string> {
      await store()
      change.mockRejectedValue({ status: 503, message: 'Down' })
      await taskLists.updateTaskList('list-a', 'Renamed')
      const { useTaskItemsStore } = await import('./taskItems')
      await useTaskItemsStore().deleteItem('list-a', 'item-a')
      const created = await useTaskItemsStore().addItem('list-a', 'Tent')
      await store()
      return created.itemId
    }

    function expectChanges(created: string): void {
      expect(pool.get('taskList', 'list-a')?.name).toBe('Renamed')
      expect(pool.get('taskItem', 'item-a')).toBeUndefined()
      expect(pool.get('taskItem', created)?.content).toBe('Tent')
      expect(pool.isTemp(created)).toBe(true)
    }

    it('[SYNC-G-101] still shows them after a visit to another workspace', async () => {
      const created = await changeOffline()

      await workspaces.switchWorkspace('ws-b')
      await settle()
      await workspaces.switchWorkspace('ws-a')
      await settle()

      expectChanges(created)
    })

    it('[SYNC-G-402] keeps showing them when the workspace comes whole from the server', async () => {
      const created = await changeOffline()

      await workspaces.switchWorkspace('ws-b')
      await settle()
      await workspaces.switchWorkspace('ws-a')
      await settle()
      server.send({
        scope: A,
        from: null,
        to: '5',
        reset: true,
        objects: [list, item],
      })
      await settle()

      expectChanges(created)
    })

    it('[SYNC-G-304] shows a creation as confirmed when only its answer was lost', async () => {
      change.mockRejectedValue({ status: 503, message: 'Down' })
      const { useTaskItemsStore } = await import('./taskItems')
      const { itemId } = await useTaskItemsStore().addItem('list-a', 'Tent')
      server.put(
        A,
        makeTaskItem({ id: itemId, taskListId: 'list-a', content: 'Tent (2)' })
      )
      server.send({ scope: A, from: '6', to: '6', confirmedMutations: [1] })
      expect(pool.isTemp(itemId)).toBe(false)
      await store()

      await workspaces.switchWorkspace('ws-b')
      await settle()
      await workspaces.switchWorkspace('ws-a')
      await settle()

      expect(pool.get('taskItem', itemId)?.content).toBe('Tent (2)')
      expect(pool.isTemp(itemId)).toBe(false)
    })

    describe('when another tab cached what the server made of a creation', () => {
      const scope = Scope.workspace('ws-a')

      async function cacheServerCopy(itemId: string): Promise<void> {
        const saved = makeTaskItem({
          id: itemId,
          taskListId: 'list-a',
          content: 'Tent (2)',
        })
        server.put(A, saved)
        await poolDb.writeObjects(
          [{ kind: 'put', scope, object: saved }],
          [{ scope, cursor: '6' }]
        )
      }

      it('[SYNC-G-304] shows it as saved when its workspace opens', async () => {
        const created = await changeOffline()
        await workspaces.switchWorkspace('ws-b')
        await settle()
        await cacheServerCopy(created)

        await workspaces.switchWorkspace('ws-a')
        await settle()

        expect(pool.get('taskItem', created)?.content).toBe('Tent (2)')
        expect(pool.isTemp(created)).toBe(false)
        await store()
        expect(await cached(created)).toMatchObject({
          content: 'Tent (2)',
        })
      })

      it('[SYNC-G-303] keeps it cached when the app starts in another workspace', async () => {
        const created = await changeOffline()
        await workspaces.switchWorkspace('ws-b')
        await settle()
        await cacheServerCopy(created)

        await restart()
        await queue.initialize()
        await store()

        expect(workspaces.currentWorkspaceId).toBe('ws-b')
        expect(queue.pendingCount).toBe(3)
        expect(await cached(created)).toMatchObject({
          content: 'Tent (2)',
        })
      })
    })

    it('[SYNC-G-601] shows nothing of them once they were refused in the meantime', async () => {
      const created = await changeOffline()
      await workspaces.switchWorkspace('ws-b')
      await settle()

      change.mockRejectedValue({ status: 422, message: 'No' })
      await queue.processQueue()
      expect(queue.rejections).toHaveLength(3)
      await store()
      await workspaces.switchWorkspace('ws-a')
      await settle()

      expect(pool.get('taskList', 'list-a')?.name).toBe(list.name)
      expect(pool.get('taskItem', 'item-a')).toBeDefined()
      expect(pool.get('taskItem', created)).toBeUndefined()
      expect(pool.hasUnconfirmedWork()).toBe(false)
    })

    it('[SYNC-G-601] shows nothing of a creation refused just before the cache is read', async () => {
      const created = await changeOffline()
      await workspaces.switchWorkspace('ws-b')
      await settle()
      const commandDb = await import('@/api/commandDb')
      const read = commandDb.getPendingCommandsIn
      vi.spyOn(commandDb, 'getPendingCommandsIn').mockImplementationOnce(
        async (workspaceId) => {
          const commands = await read(workspaceId)
          change.mockRejectedValue({ status: 422, message: 'No' })
          await queue.processQueue()
          return commands
        }
      )

      await workspaces.switchWorkspace('ws-a')
      await settle()

      expect(queue.rejections).toHaveLength(3)
      expect(pool.get('taskItem', created)).toBeUndefined()
    })

    it("[SYNC-G-303] keeps a colleague's change when a deletion is taken back from another workspace", async () => {
      await store()
      const { useTaskItemsStore } = await import('./taskItems')
      change.mockRejectedValue({ status: 503, message: 'Down' })
      await useTaskItemsStore().deleteItem('list-a', 'item-a')
      const renamed = makeTaskItem({
        ...item,
        content: 'Renamed',
        updatedAt: '2026-05-01T00:00:00.000Z',
      })
      server.put(A, renamed)
      await workspaces.switchWorkspace('ws-b')
      await settle()

      change.mockRejectedValue({ status: 422, message: 'No' })
      await queue.processQueue()
      await store()
      await workspaces.switchWorkspace('ws-a')
      await settle()

      expect(pool.get('taskItem', 'item-a')?.content).toBe('Renamed')
    })

    it('[SYNC-G-601] shows nothing of a creation refused while the workspace loads', async () => {
      const created = await changeOffline()
      await workspaces.switchWorkspace('ws-b')
      await settle()
      const load = poolDb.loadObjectsByType
      vi.spyOn(poolDb, 'loadObjectsByType').mockImplementation(
        async (scope, type) => {
          const objects = await load(scope, type)
          if (type === 'taskItem') {
            change.mockRejectedValue({ status: 422, message: 'No' })
            await queue.processQueue()
          }
          return objects
        }
      )

      await workspaces.switchWorkspace('ws-a')
      await settle()

      expect(queue.rejections).toHaveLength(3)
      expect(pool.get('taskItem', 'item-a')).toBeDefined()
      expect(pool.get('taskItem', created)).toBeUndefined()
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

    expect(server.pulls).toEqual([{ scope: A, cursor: '5' }])
  })

  it('adds what changes to the stored copy it opened', async () => {
    await store()
    await restart()
    server.put(A, makeTaskList({ id: 'list-1', workspaceId: 'ws-a' }))
    await store()
    expect(await cached('list-1')).toBeDefined()

    await workspaces.switchWorkspace('ws-b')
    await settle()
    const [lists, { cursors }] = await Promise.all([
      poolDb.loadObjectsByType(Scope.workspace('ws-a'), 'taskList'),
      poolDb.loadMeta(),
    ])
    vi.resetModules()
    const otherTab = await import('@/api/poolDb')
    await otherTab.replaceScope(
      Scope.workspace('ws-a'),
      lists,
      undefined,
      cursors.get(Scope.workspace('ws-a'))
    )
    await workspaces.switchWorkspace('ws-a')
    await settle()
    server.put(A, makeTaskList({ id: 'list-2', workspaceId: 'ws-a' }))
    await store()

    expect(await cached('list-2')).toBeDefined()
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
      cursor: '6',
    })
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

  it('[SYNC-G-804] loads the workspace whole when a repair comes while its objects are read', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    server.pulls.length = 0
    const load = poolDb.loadObjectsByType
    vi.spyOn(poolDb, 'loadObjectsByType').mockImplementation(
      async (scope, type) => {
        if (type === 'taskItem') socket.rebuildFromServer()
        return load(scope, type)
      }
    )

    await workspaces.switchWorkspace('ws-a')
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

  it('[SYNC-G-1009] tells a link that waits for an answer that comes after the workspace was left', async () => {
    await settle()
    server.stopAnswering()
    const caughtUp = socket.catchUp(A)
    await workspaces.switchWorkspace('ws-b')

    server.release()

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

  it('[SYNC-G-303] ignores a stuck cache that answers after the server did', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    server.remove(A, list)
    const stored = await poolDb.loadMeta()
    let answer!: (meta: typeof stored) => void
    vi.spyOn(poolDb, 'loadMeta').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    vi.useFakeTimers()
    await workspaces.switchWorkspace('ws-a')
    await vi.advanceTimersByTimeAsync(5_000)
    vi.useRealTimers()

    answer(stored)
    await settle()

    expect(pool.get('taskItem', 'item-a')).toBeDefined()
    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(socket.getCursor(A)).toBe('6')
  })

  it("[SYNC-G-316] adds nothing to another tab's first part after a load that took too long", async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    const commandDb = await import('@/api/commandDb')
    let answer!: (commands: []) => void
    vi.spyOn(commandDb, 'getPendingCommandsIn').mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    vi.useFakeTimers()
    await workspaces.switchWorkspace('ws-a')
    await vi.advanceTimersByTimeAsync(5_000)
    vi.useRealTimers()
    await settle()
    vi.resetModules()
    const otherTab = await import('@/api/poolDb')
    await otherTab.replaceScope(Scope.workspace('ws-a'), [])

    answer([])
    await settle()
    server.put(A, makeTaskList({ id: 'list-1', workspaceId: 'ws-a' }))
    await store()

    expect(await cached('list-1')).toBeUndefined()
    const { cursors } = await poolDb.loadMeta()
    expect(cursors.has(Scope.workspace('ws-a'))).toBe(false)
  })

  it('[SYNC-G-303] does not load the cache over the workspace that is open', async () => {
    await store()
    server.remove(A, list)
    server.stopAnswering()

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(server.pulls.at(-1)).toEqual({ scope: A, cursor: '6' })
  })

  it('[SYNC-G-303] opens the workspace the server moves the user to from its own cache', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    server.remove(A, list)
    server.pulls.length = 0

    server.workspaceIds = ['ws-a']
    server.reconnect()
    await settle()

    expect(workspaces.currentWorkspaceId).toBe('ws-a')
    expect(server.pulls.filter(({ scope }) => scope === A)).toEqual([
      { scope: A, cursor: '5' },
    ])
    expect(socket.getCursor(B)).toBeUndefined()
    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(pool.get('member', 'colleague-a')).toBeDefined()
  })

  it('takes the workspace the server moves the user out of from memory at once', () => {
    expect(pool.get('taskList', 'list-a')).toBeDefined()

    server.workspaceIds = ['ws-b']
    server.reconnect()

    expect(workspaces.currentWorkspaceId).toBe('ws-b')
    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(socket.hasArrived(A)).toBe(false)
  })

  it('takes the workspace the user leaves from memory at once', async () => {
    const switched = workspaces.switchWorkspace('ws-b')

    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(socket.hasArrived(A)).toBe(false)
    await switched
  })

  it('stops loading a workspace when the user signs out', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()

    await workspaces.switchWorkspace('ws-a')
    socket.$reset()
    pool.$reset()
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(socket.getCursor(A)).toBeUndefined()
    expect(socket.hasArrived(Scope.personal())).toBe(false)
  })

  it('forgets only what it knew of the workspace the user leaves', async () => {
    expect(socket.hasArrived(Scope.workspace('ws-a'))).toBe(true)

    await workspaces.switchWorkspace('ws-b')
    await settle()

    expect(socket.hasArrived(Scope.workspace('ws-a'))).toBe(false)
    expect(socket.isComplete(PERSONAL)).toBe(true)
    expect(socket.getCursor(PERSONAL)).toBe('4')
    expect(socket.caughtUpScopes).toEqual([
      Scope.personal(),
      Scope.workspace('ws-b'),
    ])
  })

  it('[SYNC-G-313] passes on a check that is asked for while the workspace opens', async () => {
    await workspaces.switchWorkspace('ws-b')
    await settle()

    await workspaces.switchWorkspace('ws-a')
    socket.verifyWorkspace()
    await settle()

    expect(server.verified).toEqual([A])
  })

  it('knows how old the data is, also when offline on the way back', async () => {
    const synced = socket.getSyncedAt('ws-a')
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    socket.restoreScope({ scope: A, syncedAt: 'unknown' })
    server.stopAnswering()

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(synced).toBeDefined()
    expect(socket.getSyncedAt('ws-a')).toBe(synced)
  })

  it('does not write what it reads from the cache back to it', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    server.stopAnswering()
    const write = vi.spyOn(poolDb, 'writeObjects')

    await workspaces.switchWorkspace('ws-a')
    await settle()
    await store()

    const written = write.mock.calls.flatMap(([writes]) => writes)
    expect(written.filter((w) => w.scope === Scope.workspace('ws-a'))).toEqual(
      []
    )
  })

  it('[SYNC-G-1005] does not take the second part of a first load for the whole of it, after leaving and coming back', async () => {
    server.stopAnswering()
    await workspaces.switchWorkspace('ws-b')
    await workspaces.switchWorkspace('ws-a')

    server.send({
      scope: A,
      from: null,
      to: '5',
      reset: false,
      syncedAt: '2026-01-01T00:00:00.000Z',
      objects: [item],
    })

    expect(socket.getCursor(A)).toBeUndefined()
    expect(socket.isComplete(A)).toBe(false)
  })

  it('[SYNC-G-804] still loads the workspace whole when the user leaves before a repair is done', async () => {
    await store()
    server.stopAnswering()
    socket.rebuildFromServer()
    await workspaces.switchWorkspace('ws-b')
    server.release()
    await settle()
    server.pulls.length = 0

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(server.pulls).toEqual([{ scope: A, cursor: null }])
  })

  it('loads a workspace the user lost while offline, and got back, whole', async () => {
    await store()
    server.workspaceIds = []
    server.reconnect()
    expect(workspaces.currentWorkspaceId).toBeNull()
    expect(socket.getCursor(A)).toBeUndefined()

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeDefined()
    expect(pool.get('member', 'colleague-a')).toBeDefined()
  })

  it('loads a workspace once when it is opened twice', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    const read = vi.spyOn(poolDb, 'loadMeta')
    server.pulls.length = 0

    await workspaces.switchWorkspace('ws-a')
    const caughtUp = socket.catchUp(A)
    await workspaces.switchWorkspace('ws-a')
    await caughtUp

    expect(read).toHaveBeenCalledTimes(1)
  })

  it('[SYNC-G-313] loads a workspace whole on the way back whose check failed after the user left it', async () => {
    await store()
    server.pulls.length = 0
    server.send({
      scope: A,
      from: '5',
      to: '5',
      reset: false,
      syncedAt: '2026-01-01T00:00:00.000Z',
      checksum: 'another',
    })
    await workspaces.switchWorkspace('ws-b')
    await settle()
    expect(server.pulls.filter(({ scope }) => scope === A)).toEqual([])

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(server.pulls.filter(({ scope }) => scope === A)).toEqual([
      { scope: A, cursor: null },
    ])
  })

  it('[SYNC-G-313] loads a workspace whole whose check fails while it opens again', async () => {
    await store()
    server.pulls.length = 0
    server.send({
      scope: A,
      from: '5',
      to: '5',
      reset: false,
      syncedAt: '2026-01-01T00:00:00.000Z',
      checksum: 'another',
    })

    void workspaces.switchWorkspace('ws-b')
    void workspaces.switchWorkspace('ws-a')
    await settle()

    expect(server.pulls.filter(({ scope }) => scope === A).at(-1)).toEqual({
      scope: A,
      cursor: null,
    })
  })

  it('[SYNC-G-201] shows the whole cached workspace offline, also when a repair comes while it opens', async () => {
    await store()
    await workspaces.switchWorkspace('ws-b')
    await settle()
    server.stopAnswering()

    await workspaces.switchWorkspace('ws-a')
    socket.rebuildFromServer()
    await settle()

    expect(pool.get('taskItem', 'item-a')).toBeDefined()
    expect(socket.isComplete(A)).toBe(true)
    expect(socket.getCursor(A)).toBeUndefined()
  })

  it('[SYNC-G-205] does not take what is stored during a repair for the whole workspace', async () => {
    await store()
    server.stopAnswering()
    const { useSyncStatusStore } = await import('./syncStatus')
    pool.importObjects([makeTaskList({ id: 'list-new' })], {
      scope: Scope.workspace('ws-a'),
    })

    const empty = poolDb.clearAll
    vi.spyOn(poolDb, 'clearAll').mockImplementation(async () => {
      const emptied = empty()
      await store()
      await emptied
    })

    await useSyncStatusStore().repair()
    await workspaces.switchWorkspace('ws-b')
    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeUndefined()
    expect(socket.isComplete(A)).toBe(false)
  })

  it('[SYNC-G-201] counts the cached workspace as loaded offline, also when it has to load whole', async () => {
    await store()
    server.stopAnswering()
    socket.rebuildFromServer()
    await workspaces.switchWorkspace('ws-b')

    await workspaces.switchWorkspace('ws-a')
    await settle()

    expect(pool.get('taskList', 'list-a')).toBeDefined()
    expect(socket.isComplete(A)).toBe(true)
    expect(socket.getCursor(A)).toBeUndefined()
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
