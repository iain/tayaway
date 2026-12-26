import { computed, markRaw, reactive } from 'vue'
import { Scope } from '@/api/scope'

// A workspace on its way from the cache into the pool
export interface CacheLoad {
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
  // Whether it has arrived whole on this connection (SYNC-G-1005)
  isCaughtUp: boolean
  // Whether the server follows it on this connection, until told otherwise
  isFollowed: boolean
  cacheLoad: CacheLoad | null
}

// By server scope ("user:<id>", "workspace:<id>"), one record each, so that
// what is known of a copy goes when the copy does
export function createScopeStates() {
  const states = reactive(new Map<string, ScopeState>())

  function find(serverScope: string): ScopeState | undefined {
    return states.get(serverScope)
  }

  function update(serverScope: string, changes: Partial<ScopeState>): void {
    const state = states.get(serverScope)
    if (state) {
      Object.assign(state, changes)
    } else {
      states.set(serverScope, {
        cursor: null,
        syncedAt: null,
        isLoaded: false,
        firstPart: null,
        isCaughtUp: false,
        isFollowed: false,
        cacheLoad: null,
        ...changes,
      })
    }
  }

  function startCacheLoad(serverScope: string): CacheLoad {
    // Raw, as it is compared to tell whether it is still the current one
    const load = markRaw<CacheLoad>({
      holdsPulls: true,
      overtaken: false,
      needsWhole: false,
      verify: false,
      requestIds: [],
    })
    update(serverScope, { cacheLoad: load })
    return load
  }

  // Whether memory holds something of the scope, if only the first part
  function hasArrived(serverScope: string): boolean {
    const state = find(serverScope)
    return state !== undefined && (state.isLoaded || state.firstPart !== null)
  }

  function isComplete(serverScope: string, objectType?: string): boolean {
    const state = find(serverScope)
    if (state?.firstPart) {
      return state.firstPart.types.some((type) => type === objectType)
    } else {
      return state?.isLoaded ?? false
    }
  }

  // Whether every collection of one event has arrived: with the whole
  // scope, or with a first part that put that event first
  function isEventComplete(serverScope: string, eventId: string): boolean {
    const state = find(serverScope)
    if (state?.firstPart) {
      return state.firstPart.eventId === eventId
    } else {
      return state?.isLoaded ?? false
    }
  }

  const caughtUpScopes = computed(() =>
    [...states]
      .filter(([, state]) => state.isCaughtUp)
      .map(([serverScope]) => Scope.fromServer(serverScope))
      .filter((scope) => scope !== null)
  )

  function forgetCaughtUp(): void {
    for (const state of states.values()) {
      state.isCaughtUp = false
    }
  }

  function forgetFollowed(): void {
    for (const state of states.values()) {
      state.isFollowed = false
    }
  }

  function workspaceScopes(): string[] {
    return [...states.keys()].filter((name) => name.startsWith('workspace:'))
  }

  function cursorEntries(): [string, string][] {
    return [...states].flatMap(([serverScope, { cursor }]) => {
      if (cursor === null) {
        return []
      } else {
        return [[serverScope, cursor] as [string, string]]
      }
    })
  }

  return {
    find,
    update,
    forget: (serverScope: string) => states.delete(serverScope),
    names: () => [...states.keys()],
    startCacheLoad,
    hasArrived,
    isComplete,
    isEventComplete,
    caughtUpScopes,
    forgetCaughtUp,
    forgetFollowed,
    workspaceScopes,
    cursorEntries,
  }
}
