import { ref, computed, watch } from 'vue'
import { defineStore } from 'pinia'
import { useObjectPoolStore } from './objectPool'
import { useAuthStore } from './auth'
import { useMutation } from '@/composables/useMutation'
import { nowIso } from '@/utils/date'
import type { PoolApiResponse, PoolWorkspace, PoolObject } from '@/types/pool'
import { OBJECT_TYPES } from '@/types/pool'
import { loadObjectsByType } from '@/api/poolDb'
import { Scope } from '@/api/scope'
import { provideActiveScopeId } from '@/api/activeScope'
import { WORKSPACE_AREAS, type WorkspaceArea } from '@/utils/workspaceAreas'

// Roles that may configure a workspace. Mirrors WorkspacePolicy#edit — the
// same bar as managing members.
const ADMIN_ROLES = ['admin', 'owner']

// Exported so tests can use the same key without hardcoding the string.
export const WORKSPACE_ID_STORAGE_KEY = 'current_workspace_id'
const STORAGE_KEY = WORKSPACE_ID_STORAGE_KEY
const LINKED_KEY = 'linked_workspace_id'

export const useWorkspaceStore = defineStore('workspace', () => {
  const currentWorkspaceId = ref<string | null>(null)

  // From a link opened before start-up chose a workspace; start-up takes it
  // if the user belongs to it. In sessionStorage, so it's this tab's alone and
  // a reload before the server has answered doesn't lose it.
  const linkedWorkspaceId = ref(sessionStorage.getItem(LINKED_KEY))

  function rememberLink(id: string): void {
    linkedWorkspaceId.value = id
    sessionStorage.setItem(LINKED_KEY, id)
  }

  function forgetLink(): void {
    linkedWorkspaceId.value = null
    sessionStorage.removeItem(LINKED_KEY)
  }

  const pool = useObjectPoolStore()

  const currentWorkspace = computed<PoolWorkspace | undefined>(() => {
    if (!currentWorkspaceId.value) return undefined
    return pool.get('workspace', currentWorkspaceId.value)
  })

  const allWorkspaces = computed<PoolWorkspace[]>(() => {
    return pool.getAll('workspace')
  })

  // Workspaces the server took away: a row can outlive that until the
  // personal sync removes it
  const lostWorkspaceIds = ref<ReadonlySet<string>>(new Set())

  // Says whether it's news: a loss can be reported more than once
  function markLost(id: string): boolean {
    const isNews = !lostWorkspaceIds.value.has(id)
    lostWorkspaceIds.value = new Set([...lostWorkspaceIds.value, id])
    return isNews
  }

  function markRegained(id: string): void {
    const rest = new Set(lostWorkspaceIds.value)
    rest.delete(id)
    lostWorkspaceIds.value = rest
  }

  function isYours(id: string): boolean {
    return (
      allWorkspaces.value.some((w) => w.id === id) &&
      !lostWorkspaceIds.value.has(id)
    )
  }

  // The one start-up moved out of, because the server's list lacks it
  const leftAtStartUp = ref<string | null>(null)

  const otherWorkspaces = computed<PoolWorkspace[]>(() => {
    return allWorkspaces.value.filter((w) => w.id !== currentWorkspaceId.value)
  })

  // The workspaces this user administers, in the same order as the selector.
  //
  // Deliberately derived from our own membership rows rather than from
  // `workspace.permissions`: the personal sync serializes workspaces without
  // a viewer, so only the *active* workspace carries permissions. Membership
  // rows for every workspace do arrive on the personal channel, and they
  // carry the role.
  const administeredWorkspaces = computed<PoolWorkspace[]>(() => {
    const userId = useAuthStore().currentUserId
    if (!userId) return []
    const adminIds = new Set(
      pool
        .getAll('member')
        .filter((m) => m.userId === userId && ADMIN_ROLES.includes(m.role))
        .map((m) => m.workspaceId)
    )
    return allWorkspaces.value.filter((w) => adminIds.has(w.id))
  })

  let serverHasAnswered = false

  // The server's answer to which workspaces we belong to, on every connect.
  // This tab's own selection goes before the stored one, which another tab
  // may have changed.
  function initialize(workspaceIds: string[]): void {
    const previous = currentWorkspaceId.value
    const preferred = [
      linkedWorkspaceId.value,
      previous,
      localStorage.getItem(STORAGE_KEY),
    ]
    const chosen =
      preferred.find((id) => id !== null && workspaceIds.includes(id)) ??
      workspaceIds[0] ??
      null

    forgetLink()
    serverHasAnswered = true
    workspaceIds.forEach(markRegained)
    currentWorkspaceId.value = chosen
    if (chosen === null) {
      localStorage.removeItem(STORAGE_KEY)
    } else {
      localStorage.setItem(STORAGE_KEY, chosen)
    }

    if (previous !== null && previous !== chosen) {
      if (!workspaceIds.includes(previous)) {
        leftAtStartUp.value = previous
      }
      pool.clearScope(Scope.workspace(previous))
      if (chosen !== null) void hydrateCachedWorkspace(chosen)
    }
  }

  // The workspace to show from the cache: a link's, once the cache is seen
  // to hold it, and otherwise the last one used
  function workspaceToRestore(): string | null {
    const linked = linkedWorkspaceId.value
    if (linked !== null && pool.get('workspace', linked)) {
      return linked
    } else {
      return localStorage.getItem(STORAGE_KEY)
    }
  }

  // Cold start, before the server has said which workspaces we belong to.
  // The stored choice stays as it is, and a link stays pending, so the
  // server's list can still overrule a cache that's out of date.
  function restoreFromCache(): void {
    const id = workspaceToRestore()
    const undecided = currentWorkspaceId.value === null
    if (undecided && id !== null && pool.get('workspace', id)) {
      currentWorkspaceId.value = id
    }
  }

  // Single entry point for "user wants to be in workspace X." Updates local
  // state, clears the previous workspace's scope from the pool (objects also
  // in personal scope survive — the workspace selector, own memberships,
  // notifications), kicks off cache hydration so the UI shows something
  // instantly on switch-back, and tells the server to swap our workspace
  // subscription. Callers in components don't need to coordinate these
  // steps themselves.
  async function switchWorkspace(id: string): Promise<void> {
    const previousId = currentWorkspaceId.value
    forgetLink()
    leftAtStartUp.value = null
    currentWorkspaceId.value = id
    localStorage.setItem(STORAGE_KEY, id)
    if (previousId && previousId !== id) {
      pool.clearScope(Scope.workspace(previousId))
    }

    const { useWebSocketStore } = await import('./websocket')
    useWebSocketStore().sendSwitchWorkspace(id)

    void hydrateCachedWorkspace(id)
  }

  // A link into one workspace, such as a task reminder's, opened while
  // another may be showing. Only a workspace the user belongs to; before
  // startup has chosen one, it's left for startup, which takes it only if
  // they belong to it and otherwise keeps their last choice.
  async function openFromLink(id: string): Promise<void> {
    if (currentWorkspaceId.value === null) {
      rememberLink(id)
    } else if (id !== currentWorkspaceId.value && isYours(id)) {
      await switchWorkspace(id)
    }
  }

  async function hydrateCachedWorkspace(id: string): Promise<void> {
    const scope = Scope.workspace(id)
    for (const type of OBJECT_TYPES) {
      // Stop if the user has switched again — don't hydrate stale data
      // into a different workspace's active view.
      if (currentWorkspaceId.value !== id) return
      try {
        const cached: PoolObject[] = await loadObjectsByType(scope, type)
        if (cached.length > 0 && currentWorkspaceId.value === id) {
          pool.importObjects(cached, { scope, fromCache: true })
          // Yield after a non-empty import so the browser can paint
          // between chunks. Empty buckets are cheap and don't need it.
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        }
      } catch {
        // IndexedDB unavailable — proceed without cached data.
      }
    }
  }

  // Track whether we've ever seen the authoritative workspace list. Until the
  // first non-empty list arrives, an empty pool is "not loaded yet" rather
  // than "you have no workspaces" — guards the cold-start path before the
  // personal sync hydrates the pool.
  let workspacesEverLoaded = false

  // If the user gets removed from the workspace they're currently looking at,
  // the personal-channel broadcast drops the workspace row from the pool.
  // Redirect to the next remaining workspace so the UI doesn't sit on a stale
  // workspace context. If there are no workspaces left, clear and let the
  // empty state take over.
  //
  // `flush: 'sync'` runs the handler in the same microtask as the pool
  // mutation; the alternative ('pre' / 'post') defers to the next render
  // tick, by which point a route guard or computed reading
  // currentWorkspaceId can have already evaluated against the stale id.
  // `immediate: true` lets the gate fire on registration; the
  // workspacesEverLoaded flag stops the cold start from clearing the
  // active workspace before personal sync delivers the workspace list.
  watch(
    allWorkspaces,
    (all) => {
      if (all.length > 0) workspacesEverLoaded = true
      if (!workspacesEverLoaded) return
      const wsId = currentWorkspaceId.value
      if (!wsId) return
      if (all.length === 0) {
        currentWorkspaceId.value = null
        localStorage.removeItem(STORAGE_KEY)
        return
      }
      if (!all.some((w) => w.id === wsId)) {
        const next = all.find((w) => isYours(w.id)) ?? all[0]!
        switchWorkspace(next.id).catch((e) => {
          console.error('Auto-switch after workspace removal failed', e)
        })
      }
    },
    { flush: 'sync', immediate: true }
  )

  // Someone in no workspace who gets one, by an invite or by creating it,
  // goes there. One they're creating only counts once the server has it. Not
  // flushed in sync: a message can take several away, one after the other.
  watch(allWorkspaces, (all) => {
    const first = all.find((w) => isYours(w.id) && !pool.isTemp(w.id))
    if (serverHasAnswered && currentWorkspaceId.value === null && first) {
      switchWorkspace(first.id).catch((e) => {
        console.error('Opening the first workspace failed', e)
      })
    }
  })

  const { loading, error, create, update } = useMutation()

  // Creates a workspace and moves into it. The server makes the caller its
  // owner, so the membership comes back with the workspace and the new
  // group is administrable straight away.
  async function createWorkspace(
    name: string,
    timezone: string,
    features: WorkspaceArea[] = [...WORKSPACE_AREAS]
  ): Promise<{ workspaceId: string; queued: boolean }> {
    const workspaceId = crypto.randomUUID()
    const now = nowIso()
    const tempWorkspace: PoolWorkspace = {
      id: workspaceId,
      objectType: 'workspace',
      name,
      timezone,
      features,
      memberIds: [],
      createdAt: now,
      updatedAt: now,
    }

    const result = await create(
      'Failed to create workspace',
      tempWorkspace,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>('POST', '/workspaces', {
          id: workspaceId,
          name,
          timezone,
          features,
        }),
      // Where the server files it: with the user's workspaces, and its own
      { scopes: [Scope.personal(), Scope.workspace(workspaceId)] }
    )

    if (!result.queued) {
      await switchWorkspace(workspaceId)
    }

    return { workspaceId, queued: result.queued }
  }

  async function updateWorkspace(
    id: string,
    changes: { name?: string; timezone?: string; features?: WorkspaceArea[] }
  ): Promise<void> {
    await update(
      'Failed to update workspace',
      'workspace',
      id,
      changes,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'PATCH',
          `/workspaces/${id}`,
          changes
        )
    )
  }

  function $reset(): void {
    currentWorkspaceId.value = null
    lostWorkspaceIds.value = new Set()
    leftAtStartUp.value = null
    forgetLink()
    serverHasAnswered = false
    localStorage.removeItem(STORAGE_KEY)
    loading.value = false
    error.value = null
  }

  return {
    currentWorkspaceId,
    linkedWorkspaceId,
    leftAtStartUp,
    currentWorkspace,
    allWorkspaces,
    otherWorkspaces,
    administeredWorkspaces,
    loading,
    error,
    initialize,
    workspaceToRestore,
    restoreFromCache,
    switchWorkspace,
    openFromLink,
    isYours,
    markLost,
    markRegained,
    createWorkspace,
    updateWorkspace,
    $reset,
  }
})

// The sync engine reads the scope to stamp requests and queued commands
provideActiveScopeId(() => useWorkspaceStore().currentWorkspaceId)
