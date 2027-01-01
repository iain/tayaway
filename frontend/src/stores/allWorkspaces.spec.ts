// Every workspace of the user is loaded and kept in sync, whichever one is
// showing, with the real stores and a real cache database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
// Loads the app before the first test, which would otherwise run out of time
// on a slow computer
import '@/api/startSync'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import { FakeServer } from '@/test/fakeServer'
import {
  makeChoreRoster,
  makeEvent,
  makeExpense,
  makeNotification,
  makeTaskList,
  makeWorkspace,
} from '@/test/factories'
import { closePage, leaveApp, openOnlyTab } from '@/test/appPage'
import { untilQuiet } from '@/test/untilQuiet'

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

// Long, as they are only for a test that hangs: none depends on time
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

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

  async function restart(): Promise<void> {
    await leaveApp()
    await closePage({ persistence, socket, queue })
    await start()
  }

  async function untilLoaded(...scopes: Scope[]): Promise<void> {
    await untilQuiet()
    for (const scope of scopes) {
      expect(socket.isComplete(scope)).toBe(true)
    }
  }

  async function filedUnder(): Promise<(string | null | undefined)[]> {
    const { getPendingCommands } = await import('@/api/commandDb')
    const commands = await getPendingCommands()
    return commands.map(({ workspaceId }) => workspaceId)
  }

  beforeEach(async () => {
    change.mockReset()
    vi.stubGlobal('indexedDB', new IDBFactory())
    localStorage.setItem(STORAGE_NAMES.queueOwnerKey, 'user-1')
    localStorage.setItem('current_workspace_id', 'ws-a')
    server = new FakeServer()
    server.install()
    openOnlyTab()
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
    await closePage({ persistence, socket, queue })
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
    server.online = false
    await restart()
    await untilLoaded(A, B)

    expect(pool.get('taskList', 'list-of-ws-b')).toBeDefined()
    expect(socket.hasSynced).toBe(false)
  })

  it('[SYNC-G-319] asks each only for what changed since the last start', async () => {
    await start()
    await untilLoaded(A, B)
    await restart()
    await untilQuiet()
    expect(socket.caughtUpScopes).toContain(B)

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

  describe('a change in one that is not showing', () => {
    beforeEach(async () => {
      server.put(B, makeEvent({ id: 'event-of-ws-b', workspaceId: 'ws-b' }))
      server.put(
        B,
        makeExpense({ id: 'expense-of-ws-b', eventId: 'event-of-ws-b' })
      )
      server.put(
        B,
        makeChoreRoster({ id: 'roster-of-ws-b', eventId: 'event-of-ws-b' })
      )
      await start()
      await untilLoaded(A, B)
      change.mockRejectedValue({ status: 503, message: 'Down' })
    })

    it('is filed under the workspace of what it updates', async () => {
      const { useTaskListsStore } = await import('./taskLists')
      await useTaskListsStore().updateTaskList('list-of-ws-b', 'Renamed')

      expect(await filedUnder()).toEqual(['ws-b'])
    })

    it('is filed under the workspace of what it adds to', async () => {
      const { useTaskItemsStore } = await import('./taskItems')
      await useTaskItemsStore().addItem('list-of-ws-b', 'New')

      expect(await filedUnder()).toEqual(['ws-b'])
      const added = pool.getAll('taskItem').find((i) => i.content === 'New')!
      expect(pool.scopesOf(added.id)).toEqual([B])
    })

    it('is filed under the workspace of what it deletes, held for Undo', async () => {
      const { useUndoDelete } = await import('@/composables/useUndoDelete')
      await useUndoDelete().undoableDelete({
        objectType: 'taskList',
        objectId: 'list-of-ws-b',
        message: 'Deleted',
        apiPath: '/task-lists/list-of-ws-b',
      })

      expect(await filedUnder()).toEqual(['ws-b'])
    })

    it('keeps together what it creates at once', async () => {
      const { useExpensesStore } = await import('./expenses')
      const { expenseId } = await useExpensesStore().createExpense(
        'event-of-ws-b',
        'Food',
        10,
        '2026-07-01',
        '2026-07-02',
        [{ userId: 'user-2', factor: 1 }]
      )

      const [participant] = pool.getAll('expenseParticipant')
      expect(pool.scopesOf(expenseId)).toEqual([B])
      expect(pool.scopesOf(participant!.id)).toEqual([B])
    })

    it('[SYNC-G-101] still shows there after a restart', async () => {
      const { useTaskItemsStore } = await import('./taskItems')
      const { itemId } = await useTaskItemsStore().addItem(
        'list-of-ws-b',
        'New'
      )

      await restart()
      await untilLoaded(A, B)

      expect(pool.get('taskItem', itemId)?.content).toBe('New')
      expect(pool.scopesOf(itemId)).toEqual([B])
    })

    // These show nothing until the server answers
    it.each([
      [
        'a poll',
        async () => {
          const { useDatePollsStore } = await import('./datePolls')
          await useDatePollsStore().createPoll('event-of-ws-b', '2099-01-15')
        },
      ],
      [
        'a settlement',
        async () => {
          const { useSettlementsStore } = await import('./settlements')
          await useSettlementsStore().createSettlement('event-of-ws-b')
        },
      ],
      [
        'a reverted expense',
        async () => {
          const { useExpensesStore } = await import('./expenses')
          await useExpensesStore().revertExpense('expense-of-ws-b')
        },
      ],
      [
        'an autofilled roster',
        async () => {
          const { useChoreRostersStore } = await import('./choreRosters')
          await useChoreRostersStore().autofill('roster-of-ws-b')
        },
      ],
      [
        'reassigned chores',
        async () => {
          const { useChoreRostersStore } = await import('./choreRosters')
          await useChoreRostersStore().reassignStale('roster-of-ws-b')
        },
      ],
      [
        'a cleared roster',
        async () => {
          const { useChoreRostersStore } = await import('./choreRosters')
          await useChoreRostersStore().clearUnpinned('roster-of-ws-b')
        },
      ],
      [
        'an invitation',
        async () => {
          const { useMembersStore } = await import('./members')
          await useMembersStore().createInvite('a@example.com', 'A', 'ws-b')
        },
      ],
      [
        'a reminder of an invitation',
        async () => {
          const { useMembersStore } = await import('./members')
          await useMembersStore().sendReminder('invite-1', 'ws-b')
        },
      ],
    ])('is filed under its workspace: %s', async (_name, make) => {
      await make()

      expect(await filedUnder()).toEqual(['ws-b'])
    })
  })

  it("files a change to a workspace of which only the user's own data arrived under it", async () => {
    server.put('user:user-1', makeWorkspace({ id: 'ws-c', name: 'Club' }))
    await start()
    await untilLoaded(A, B)
    expect(pool.scopesOf('ws-c')).toEqual([Scope.personal()])
    change.mockRejectedValue({ status: 503, message: 'Down' })

    await workspaces.updateWorkspace('ws-c', { name: 'Team' })

    expect(await filedUnder()).toEqual(['ws-c'])
  })

  it("files a change that is only the user's own under the current one", async () => {
    server.put('user:user-1', makeNotification({ id: 'notification-1' }))
    await start()
    await untilLoaded(A, B)
    change.mockRejectedValue({ status: 503, message: 'Down' })

    const { useInboxStore } = await import('./inbox')
    await useInboxStore().markRead('notification-1')

    expect(await filedUnder()).toEqual(['ws-a'])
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

  it('[SYNC-G-1009] has downloaded everything only once they all arrived', async () => {
    await start()
    await untilLoaded(A, B)
    expect(socket.isAllCaughtUp).toBe(true)

    server.stopAnswering()
    server.reconnect()
    expect(socket.isAllCaughtUp).toBe(false)

    // The personal data and the current workspace
    server.held!.splice(0, 2).forEach((answer) => answer())
    expect(socket.caughtUpScopes).toContain(A)
    expect(socket.isAllCaughtUp).toBe(false)

    server.release()
    expect(socket.isAllCaughtUp).toBe(true)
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
    await leaveApp()
    const { loadObjectsByType } = await import('@/api/poolDb')
    expect(await loadObjectsByType(B, 'taskList')).toHaveLength(1)

    server.workspaceIds = ['ws-a']
    server.reconnect()

    expect(pool.get('taskList', 'list-of-ws-b')).toBeUndefined()
    expect(workspaces.isYours('ws-b')).toBe(false)
    expect(socket.follows(B)).toBe(false)
    expect(pool.get('taskList', 'list-of-ws-a')).toBeDefined()
    await untilQuiet()
    expect(await loadObjectsByType(B, 'taskList')).toEqual([])
  })

  it('[SYNC-G-701] says so when the user’s own data then comes whole, naming no losses', async () => {
    await start()
    await untilLoaded(A, B)
    const { useNotificationsStore } = await import('./notifications')
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')

    server.workspaceIds = ['ws-a']
    server.stopAnswering()
    server.reconnect()
    server.send({
      scope: 'user:user-1',
      from: null,
      to: '9',
      reset: true,
      syncedAt: new Date().toISOString(),
      objects: [makeWorkspace({ id: 'ws-a', name: 'ws-a' })],
    })

    expect(showInfo.mock.calls).toEqual([
      ['You no longer have access to ws-b.'],
    ])
  })

  it('keeps one made offline as the user’s, though the server doesn’t know it yet', async () => {
    await start()
    await untilLoaded(A, B)
    change.mockReturnValue(new Promise(() => {}))
    void workspaces.createWorkspace('Club', 'Europe/Amsterdam', [])
    await untilQuiet()
    expect(workspaces.allWorkspaces).toHaveLength(3)
    const club = workspaces.allWorkspaces.find(({ name }) => name === 'Club')!
    await workspaces.switchWorkspace(club.id)
    expect(socket.follows(Scope.workspace(club.id))).toBe(true)

    server.reconnect()

    expect(workspaces.isYours(club.id)).toBe(true)
  })

  describe('while one that loads from the cache first is slow', () => {
    const SLOW = Scope.workspace('ws-aa')
    let proceed: () => void

    // Offline, with B waiting for its turn
    async function startWithSlowCache(): Promise<void> {
      const { loadObjectsByType: load } = await import('@/api/poolDb')
      const isRead = new Promise<void>((resolve) => (proceed = resolve))
      vi.doMock('@/api/poolDb', async (importOriginal) => ({
        ...(await importOriginal<typeof import('@/api/poolDb')>()),
        loadObjectsByType: async (...args: Parameters<typeof load>) => {
          if (args[0] === SLOW) await isRead
          return load(...args)
        },
      }))
      server.online = false
      await restart()
      await untilQuiet()
      expect(socket.follows(B)).toBe(true)
      expect(socket.isComplete(B)).toBe(false)
    }

    beforeEach(async () => {
      const workspace = makeWorkspace({ id: 'ws-aa', name: 'ws-aa' })
      server.put('user:user-1', workspace)
      server.put(SLOW, workspace)
      server.workspaceIds = ['ws-a', 'ws-aa', 'ws-b']
      await start()
      await untilLoaded(A, SLOW, B)
      await leaveApp()
    })

    afterEach(() => {
      proceed()
      vi.doUnmock('@/api/poolDb')
    })

    it('loads the one the server chooses at the start before it', async () => {
      localStorage.setItem('current_workspace_id', 'ws-gone')
      server.workspaceIds = ['ws-b', 'ws-aa', 'ws-a']
      await startWithSlowCache()
      expect(workspaces.currentWorkspaceId).toBeNull()

      server.online = true
      socket.reconnect()

      await untilLoaded(B)
      expect(workspaces.currentWorkspaceId).toBe('ws-b')
    })

    it('[SYNC-G-601] loads one whole where a deletion of an older build is taken back', async () => {
      const list = pool.get('taskList', 'list-of-ws-b')!
      const { writeObjects } = await import('@/api/poolDb')
      await writeObjects([
        { kind: 'delete', scope: B, objectType: 'taskList', id: list.id },
      ])
      const { addCommand, getPendingCommands } = await import('@/api/commandDb')
      await addCommand({
        method: 'DELETE',
        path: '/x',
        protocolVersion: PROTOCOL_VERSION,
        notBefore: Date.now() + 60_000,
        optimistic: {
          kind: 'destroy',
          removed: [{ object: { ...list }, scopes: [B] }],
        },
      })
      await startWithSlowCache()

      const [deletion] = await getPendingCommands()
      await queue.cancelHeld(deletion!.id)
      proceed()
      server.online = true
      socket.reconnect()

      await untilQuiet()
      expect(pool.get('taskList', 'list-of-ws-b')).toBeDefined()
    })
  })

  it('loads the one the user goes to before the others that wait', async () => {
    for (const id of ['ws-c', 'ws-d']) {
      const workspace = makeWorkspace({ id, name: id })
      server.put('user:user-1', workspace)
      server.put(Scope.workspace(id), workspace)
    }
    server.workspaceIds = ['ws-a', 'ws-b', 'ws-c', 'ws-d']
    const connect = server.connect.bind(server)
    const isConnected = new Promise<void>((resolve) => {
      vi.spyOn(server, 'connect').mockImplementation((client) => {
        connect(client)
        resolve()
      })
    })
    await start()
    // At once, before the cache of the first that waits has been read
    await isConnected
    expect(socket.follows(B)).toBe(true)

    await workspaces.switchWorkspace('ws-d')
    await untilLoaded(B, C, Scope.workspace('ws-d'))

    const pulled = server.pulls.map(({ scope }) => scope)
    expect(pulled.indexOf('workspace:ws-d')).toBeLessThan(pulled.indexOf(C))
    expect(pulled).toEqual([...new Set(pulled)])
  })
})
