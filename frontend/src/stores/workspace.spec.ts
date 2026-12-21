import { Scope } from '@/api/scope'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore, WORKSPACE_ID_STORAGE_KEY } from './workspace'
import { useObjectPoolStore } from './objectPool'
import * as poolDb from '@/api/poolDb'
import type { PoolObject } from '@/types/pool'
import { makeEvent, makeWorkspace } from '@/test/factories'

vi.mock('@/api/poolDb', () => ({
  PERSONAL_SCOPE: Scope.personal(),
  workspaceScope: (id: string) => `workspace:${id}`,
  loadObjectsByType: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ currentUserId: 'user-1' }),
}))

// Stand-in for the websocket store so switchWorkspace's dynamic import
// resolves without dragging in the real WebSocket/auth/rawApi machinery.
const sendSwitchWorkspaceMock = vi.fn()
vi.mock('./websocket', () => ({
  useWebSocketStore: () => ({
    sendSwitchWorkspace: sendSwitchWorkspaceMock,
    hasCachedData: false,
  }),
}))

describe('workspace store — switchWorkspace', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.mocked(poolDb.loadObjectsByType).mockReset().mockResolvedValue([])
    sendSwitchWorkspaceMock.mockReset()
  })

  it('asks the websocket to swap workspaces on the server', async () => {
    // Without this, clicking a workspace in the selector silently does
    // nothing — no NOTIFY, no sync. The user has to reload to recover.
    const store = useWorkspaceStore()
    store.initialize(['ws-1', 'ws-2'])

    await store.switchWorkspace('ws-2')

    expect(sendSwitchWorkspaceMock).toHaveBeenCalledWith('ws-2')
  })

  it('hydrates the new workspace cache into the pool so a switch-back shows data before the partial sync', async () => {
    const cached: PoolObject = {
      id: 'evt-cached',
      objectType: 'event',
      workspaceId: 'ws-2',
      name: 'Cached Event',
      eventDate: null,
      datePollId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject

    vi.mocked(poolDb.loadObjectsByType).mockImplementation(
      async (scope, type) => {
        if (scope === Scope.workspace('ws-2') && type === 'event')
          return [cached]
        return []
      }
    )

    const store = useWorkspaceStore()
    store.initialize(['ws-1', 'ws-2'])
    expect(store.currentWorkspaceId).toBe('ws-1')

    void store.switchWorkspace('ws-2')
    // The hydration is asynchronous — wait for it to resolve.
    await vi.waitFor(() => {
      const pool = useObjectPoolStore()
      expect(pool.get('event', 'evt-cached')).toBeDefined()
    })
  })
})

describe('workspace store — removed from current workspace', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.mocked(poolDb.loadObjectsByType).mockReset().mockResolvedValue([])
  })

  it('redirects to the next remaining workspace when the current one disappears from the personal pool', () => {
    const pool = useObjectPoolStore()
    const wsA: PoolObject = {
      id: 'ws-A',
      objectType: 'workspace',
      name: 'A',
      memberIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject
    const wsB: PoolObject = {
      id: 'ws-B',
      objectType: 'workspace',
      name: 'B',
      memberIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject
    pool.importObjects([wsA, wsB], { scope: Scope.workspace('test') })

    const store = useWorkspaceStore()
    store.initialize(['ws-A', 'ws-B'])
    void store.switchWorkspace('ws-A')
    expect(store.currentWorkspaceId).toBe('ws-A')

    // Personal channel: user was removed from ws-A — pool drops the row.
    // The watcher uses flush: 'sync' so the redirect runs in the same tick.
    pool.remove('workspace', 'ws-A')

    expect(store.currentWorkspaceId).toBe('ws-B')
  })

  it('clears the current workspace and storage when the last workspace disappears', () => {
    const pool = useObjectPoolStore()
    const ws: PoolObject = {
      id: 'ws-only',
      objectType: 'workspace',
      name: 'Only',
      memberIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject
    pool.importObjects([ws], { scope: Scope.workspace('test') })

    const store = useWorkspaceStore()
    store.initialize(['ws-only'])
    void store.switchWorkspace('ws-only')

    pool.remove('workspace', 'ws-only')

    expect(store.currentWorkspaceId).toBeNull()
    expect(localStorage.getItem('current_workspace_id')).toBeNull()
  })
})

describe('workspace store — administeredWorkspaces', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.mocked(poolDb.loadObjectsByType).mockReset().mockResolvedValue([])
  })

  function workspace(id: string, name: string): PoolObject {
    return {
      id,
      objectType: 'workspace',
      name,
      timezone: 'Europe/Amsterdam',
      memberIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject
  }

  function membership(workspaceId: string, role: string): PoolObject {
    return {
      id: `m-${workspaceId}`,
      objectType: 'member',
      workspaceId,
      userId: 'user-1',
      email: 'user@example.com',
      name: 'User One',
      role,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject
  }

  // The settings sidebar can't read this off `workspace.permissions`: the
  // personal sync serializes workspaces with no viewer, so only the active
  // workspace ever carries them. Our own membership rows do arrive for every
  // workspace, and they carry the role.
  it('lists every workspace we own or administer, not just the active one', () => {
    const pool = useObjectPoolStore()
    pool.importObjects(
      [
        workspace('ws-owned', 'Owned'),
        workspace('ws-admin', 'Administered'),
        workspace('ws-member', 'Just a member'),
        membership('ws-owned', 'owner'),
        membership('ws-admin', 'admin'),
        membership('ws-member', 'member'),
      ],
      { scope: Scope.personal() }
    )

    const store = useWorkspaceStore()
    store.initialize(['ws-member'])

    expect(store.administeredWorkspaces.map((w) => w.id)).toEqual([
      'ws-owned',
      'ws-admin',
    ])
  })
})

describe('workspace store — restoreFromCache', () => {
  function cachedWorkspace(id: string): PoolObject {
    return {
      id,
      objectType: 'workspace',
      name: id,
      memberIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as PoolObject
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
  })

  it('selects the stored workspace when the cache holds it', () => {
    localStorage.setItem('current_workspace_id', 'ws-B')
    useObjectPoolStore().importObjects(
      [cachedWorkspace('ws-A'), cachedWorkspace('ws-B')],
      { scope: Scope.personal(), fromCache: true }
    )

    const store = useWorkspaceStore()
    store.restoreFromCache()

    expect(store.currentWorkspaceId).toBe('ws-B')
  })

  it('selects the workspace of a link opened before start-up, when cached', async () => {
    localStorage.setItem('current_workspace_id', 'ws-A')
    useObjectPoolStore().importObjects(
      [cachedWorkspace('ws-A'), cachedWorkspace('ws-B')],
      { scope: Scope.personal(), fromCache: true }
    )
    const store = useWorkspaceStore()
    await store.openFromLink('ws-B')

    store.restoreFromCache()

    expect(store.currentWorkspaceId).toBe('ws-B')
  })

  it('keeps the last choice over a link to a workspace not cached', async () => {
    localStorage.setItem('current_workspace_id', 'ws-A')
    useObjectPoolStore().importObjects([cachedWorkspace('ws-A')], {
      scope: Scope.personal(),
      fromCache: true,
    })
    const store = useWorkspaceStore()
    await store.openFromLink('ws-gone')

    store.restoreFromCache()

    expect(store.currentWorkspaceId).toBe('ws-A')
  })

  it('goes back to the last choice when the server refuses a cached link', async () => {
    localStorage.setItem('current_workspace_id', 'ws-C')
    useObjectPoolStore().importObjects(
      [
        cachedWorkspace('ws-A'),
        cachedWorkspace('ws-B'),
        cachedWorkspace('ws-C'),
      ],
      { scope: Scope.personal(), fromCache: true }
    )
    const store = useWorkspaceStore()
    await store.openFromLink('ws-B')
    store.restoreFromCache()

    store.initialize(['ws-A', 'ws-C'])

    expect(store.currentWorkspaceId).toBe('ws-C')
  })

  it("leaves the server's choice alone when the cache comes in late", () => {
    localStorage.setItem('current_workspace_id', 'ws-A')
    useObjectPoolStore().importObjects(
      [cachedWorkspace('ws-A'), cachedWorkspace('ws-B')],
      { scope: Scope.personal(), fromCache: true }
    )
    const store = useWorkspaceStore()
    store.initialize(['ws-B'])
    localStorage.setItem('current_workspace_id', 'ws-A')

    store.restoreFromCache()

    expect(store.currentWorkspaceId).toBe('ws-B')
  })

  it('selects nothing when the stored workspace is not cached', () => {
    localStorage.setItem('current_workspace_id', 'ws-A')
    useObjectPoolStore().importObjects([cachedWorkspace('ws-B')], {
      scope: Scope.personal(),
      fromCache: true,
    })

    const store = useWorkspaceStore()
    store.restoreFromCache()

    expect(store.currentWorkspaceId).toBeNull()
    expect(localStorage.getItem('current_workspace_id')).toBe('ws-A')
  })

  it('drops the restored selection when the server says we have no workspaces', () => {
    localStorage.setItem('current_workspace_id', 'ws-A')
    useObjectPoolStore().importObjects([cachedWorkspace('ws-A')], {
      scope: Scope.personal(),
      fromCache: true,
    })
    const store = useWorkspaceStore()
    store.restoreFromCache()

    store.initialize([])

    expect(store.currentWorkspaceId).toBeNull()
    expect(localStorage.getItem('current_workspace_id')).toBeNull()
  })
})

describe('workspace store — openFromLink', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    sendSwitchWorkspaceMock.mockReset()
  })

  function seedWorkspaces(...ids: string[]) {
    useObjectPoolStore().importObjects(
      ids.map((id) => makeWorkspace({ id })),
      { scope: Scope.personal() }
    )
  }

  it("switches to a linked workspace the user belongs to, such as a reminder's", async () => {
    seedWorkspaces('ws-1', 'ws-2')
    const store = useWorkspaceStore()
    store.initialize(['ws-1', 'ws-2'])

    await store.openFromLink('ws-2')

    expect(store.currentWorkspaceId).toBe('ws-2')
    expect(sendSwitchWorkspaceMock).toHaveBeenCalledWith('ws-2')
  })

  it("ignores a workspace the user doesn't belong to", async () => {
    seedWorkspaces('ws-1')
    const store = useWorkspaceStore()
    store.initialize(['ws-1'])

    await store.openFromLink('ws-other')

    expect(store.currentWorkspaceId).toBe('ws-1')
    expect(sendSwitchWorkspaceMock).not.toHaveBeenCalled()
  })

  it('ignores a workspace the user just lost, until it arrives again', async () => {
    seedWorkspaces('ws-1', 'ws-2')
    const store = useWorkspaceStore()
    store.initialize(['ws-1', 'ws-2'])

    store.markLost('ws-2')
    await store.openFromLink('ws-2')
    expect(store.isYours('ws-2')).toBe(false)
    expect(store.currentWorkspaceId).toBe('ws-1')

    store.markRegained('ws-2')
    await store.openFromLink('ws-2')
    expect(store.isYours('ws-2')).toBe(true)
    expect(store.currentWorkspaceId).toBe('ws-2')
  })

  it('says whether a loss is news, and again after a reset', () => {
    const store = useWorkspaceStore()

    expect(store.markLost('ws-2')).toBe(true)
    expect(store.markLost('ws-2')).toBe(false)

    store.$reset()
    expect(store.markLost('ws-2')).toBe(true)
  })

  it("before startup has chosen, keeps the last choice over a link to a workspace the user isn't in", async () => {
    localStorage.setItem(WORKSPACE_ID_STORAGE_KEY, 'ws-1')
    const store = useWorkspaceStore()

    await store.openFromLink('ws-gone')
    store.initialize(['ws-2', 'ws-1'])

    expect(store.currentWorkspaceId).toBe('ws-1')
  })

  it('before startup has chosen, leaves it for startup to pick if the user belongs to it', async () => {
    const store = useWorkspaceStore()

    await store.openFromLink('ws-2')
    store.initialize(['ws-1', 'ws-2'])

    expect(store.currentWorkspaceId).toBe('ws-2')
  })

  it("takes the cached workspace's data away when the server confirms the linked one", async () => {
    localStorage.setItem(WORKSPACE_ID_STORAGE_KEY, 'ws-1')
    seedWorkspaces('ws-1')
    useObjectPoolStore().importObjects([makeEvent({ id: 'evt-1' })], {
      scope: Scope.workspace('ws-1'),
      fromCache: true,
    })
    const store = useWorkspaceStore()
    await store.openFromLink('ws-2')
    store.restoreFromCache()

    store.initialize(['ws-1', 'ws-2'])

    expect(store.currentWorkspaceId).toBe('ws-2')
    expect(useObjectPoolStore().get('event', 'evt-1')).toBeUndefined()
  })

  it('forgets the link once the user picks a workspace', async () => {
    localStorage.setItem(WORKSPACE_ID_STORAGE_KEY, 'ws-1')
    seedWorkspaces('ws-1', 'ws-3')
    const store = useWorkspaceStore()
    await store.openFromLink('ws-2')
    store.restoreFromCache()

    await store.switchWorkspace('ws-3')
    store.initialize(['ws-1', 'ws-2', 'ws-3'])

    expect(store.currentWorkspaceId).toBe('ws-3')
  })

  it('stays where this tab is when another tab chose otherwise', () => {
    const store = useWorkspaceStore()
    store.initialize(['ws-1', 'ws-2'])
    localStorage.setItem(WORKSPACE_ID_STORAGE_KEY, 'ws-2')

    store.initialize(['ws-1', 'ws-2'])

    expect(store.currentWorkspaceId).toBe('ws-1')
  })

  it('counts a lost workspace as yours again once the server lists it', () => {
    seedWorkspaces('ws-1', 'ws-2')
    const store = useWorkspaceStore()
    store.initialize(['ws-1', 'ws-2'])
    store.markLost('ws-2')

    store.initialize(['ws-1', 'ws-2'])

    expect(store.isYours('ws-2')).toBe(true)
  })

  it('moves on to a workspace not just lost', () => {
    seedWorkspaces('ws-1', 'ws-2', 'ws-3')
    const store = useWorkspaceStore()
    store.initialize(['ws-3', 'ws-1', 'ws-2'])
    store.markLost('ws-1')

    useObjectPoolStore().remove('workspace', 'ws-3')

    expect(store.currentWorkspaceId).toBe('ws-2')
  })

  it('keeps a link over a reload until the server has answered', async () => {
    localStorage.setItem(WORKSPACE_ID_STORAGE_KEY, 'ws-1')
    await useWorkspaceStore().openFromLink('ws-2')

    setActivePinia(createPinia())
    seedWorkspaces('ws-1', 'ws-2')
    const reloaded = useWorkspaceStore()
    reloaded.restoreFromCache()
    expect(reloaded.currentWorkspaceId).toBe('ws-2')
    reloaded.initialize(['ws-1'])

    setActivePinia(createPinia())
    expect(useWorkspaceStore().linkedWorkspaceId).toBeNull()
  })

  it("doesn't open a workspace that's going too", async () => {
    seedWorkspaces('ws-1', 'ws-2')
    const store = useWorkspaceStore()
    store.initialize([])
    sendSwitchWorkspaceMock.mockReset()

    useObjectPoolStore().remove('workspace', 'ws-1')
    useObjectPoolStore().remove('workspace', 'ws-2')
    await nextTick()
    await vi.dynamicImportSettled()

    expect(store.currentWorkspaceId).toBeNull()
    expect(sendSwitchWorkspaceMock).not.toHaveBeenCalled()
  })

  it('opens the first workspace of someone who had none, once the server has it', async () => {
    const store = useWorkspaceStore()
    store.initialize([])
    const pool = useObjectPoolStore()

    pool.set(makeWorkspace({ id: 'ws-new' }), {
      scope: Scope.personal(),
      isTemp: true,
    })
    await nextTick()
    expect(store.currentWorkspaceId).toBeNull()

    pool.importObjects([makeWorkspace({ id: 'ws-new' })], {
      scope: Scope.personal(),
    })
    await nextTick()
    expect(store.currentWorkspaceId).toBe('ws-new')
  })
})
