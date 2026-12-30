import { computed, markRaw, reactive } from 'vue'
import { Scope } from '@/api/scope'

// A workspace on its way from the cache into the pool
export interface CacheLoad {
  // For its turn, after other workspaces
  isWaiting: boolean
  holdsPulls: boolean
  // What the server sent is newer, or the user left: nothing more goes in
  overtaken: boolean
  // What the cache holds can still be shown, but not brought up to date
  needsWhole: boolean
  // Of the pulls it holds: whether one asked for a checksum, and their names
  verify: boolean
  requestIds: string[]
}

// What the first part of a first load brought: the collections that are
// complete (SYNC-G-206) and the event that is (SYNC-G-205)
interface FirstPart {
  types: string[]
  eventId: string | null
}

// What this client knows of its copy of one scope
interface ScopeState {
  // Of the last message applied. Only the server reads it (SYNC-G-318).
  cursor: string | null
  // When it last synced, to say how old its data is
  syncedAt: string | null
  // Whether it has arrived whole, from the server or the cache
  isLoaded: boolean
  // While the rest of its first load is still on its way
  firstPart: FirstPart | null
  // Whether the server sent any of it since the user opened the app
  hasSynced: boolean
  // Whether it has arrived whole on this connection (SYNC-G-1005)
  isCaughtUp: boolean
  // Whether the server follows it on this connection, until told otherwise
  isFollowed: boolean
  cacheLoad: CacheLoad | null
}

// One record for each scope, so that what is known of a copy goes when the copy
// does
export function createScopeStates() {
  const states = reactive(new Map<Scope, ScopeState>())

  function find(scope: Scope): ScopeState | undefined {
    return states.get(scope)
  }

  function update(scope: Scope, changes: Partial<ScopeState>): void {
    const state = states.get(scope)
    if (state) {
      Object.assign(state, changes)
    } else {
      states.set(scope, {
        cursor: null,
        syncedAt: null,
        isLoaded: false,
        firstPart: null,
        hasSynced: false,
        isCaughtUp: false,
        isFollowed: false,
        cacheLoad: null,
        ...changes,
      })
    }
  }

  function startCacheLoad(scope: Scope): CacheLoad {
    // Raw, as it is compared to tell whether it is still the current one
    const load = markRaw<CacheLoad>({
      isWaiting: false,
      holdsPulls: true,
      overtaken: false,
      needsWhole: false,
      verify: false,
      requestIds: [],
    })
    update(scope, { cacheLoad: load })
    return load
  }

  // Whether memory holds something of the scope, if only the first part
  function hasArrived(scope: Scope): boolean {
    const state = find(scope)
    return state !== undefined && (state.isLoaded || state.firstPart !== null)
  }

  function isComplete(scope: Scope, objectType?: string): boolean {
    const state = find(scope)
    if (state?.firstPart) {
      return state.firstPart.types.some((type) => type === objectType)
    } else {
      return state?.isLoaded ?? false
    }
  }

  // Whether every collection of one event has arrived: with the whole
  // scope, or with a first part that put that event first
  function isEventComplete(scope: Scope, eventId: string): boolean {
    const state = find(scope)
    if (state?.firstPart) {
      return state.firstPart.eventId === eventId
    } else {
      return state?.isLoaded ?? false
    }
  }

  const caughtUpScopes = computed(() =>
    [...states].filter(([, state]) => state.isCaughtUp).map(([scope]) => scope)
  )

  function forgetCaughtUp(): void {
    for (const state of states.values()) {
      state.isCaughtUp = false
    }
  }

  function forgetSynced(): void {
    for (const state of states.values()) {
      state.hasSynced = false
    }
  }

  function forgetFollowed(): void {
    for (const state of states.values()) {
      state.isFollowed = false
    }
  }

  function workspaceScopes(): Scope[] {
    return [...states.keys()].filter(
      (scope) => Scope.workspaceId(scope) !== null
    )
  }

  function cursorEntries(): [Scope, string][] {
    return [...states].flatMap(([scope, { cursor }]) => {
      if (cursor === null) {
        return []
      } else {
        return [[scope, cursor] as [Scope, string]]
      }
    })
  }

  return {
    find,
    update,
    forget: (scope: Scope) => states.delete(scope),
    names: () => [...states.keys()],
    startCacheLoad,
    hasArrived,
    isComplete,
    isEventComplete,
    caughtUpScopes,
    forgetCaughtUp,
    forgetSynced,
    forgetFollowed,
    workspaceScopes,
    cursorEntries,
  }
}
