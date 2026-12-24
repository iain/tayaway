import { useObjectPoolStore } from '@/stores'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import { Scope } from '@/api/scope'
import type { PoolObject } from '@/types/pool'
import type { DeletedObject } from '@/types/poolUpdate'

/**
 * Import pool objects and remove deletions from an API response body.
 *
 * Kept in its own module (rather than inside the API client) so the low-
 * level client stays pure and testable without a store mock, and so the
 * "server response hydrates the pool" behaviour is an explicit caller
 * choice rather than a hidden side effect of every request. The pool-
 * aware `api` wrapper in `@/api/client` calls this on GET responses, and
 * the command queue calls it on successful mutation replays.
 *
 * REST responses are tagged with the workspace's scope — that's the
 * channel the matching WebSocket broadcasts will arrive on, so the REST-
 * delivered copy and the WS-delivered copy share a scope. Callers that
 * know the originating workspace (api.get snapshots it at request time;
 * the command queue carries the workspaceId the command was enqueued in)
 * pass `scope` explicitly so a workspace switch mid-flight doesn't
 * misroute the response. Without an explicit scope we fall back to the
 * current workspace. A mutation's response names the scopes the server
 * logged each object under (`objectScopes`); those objects go there
 * instead, so a new workspace isn't filed under the one it was made in.
 * Nothing goes into a scope whose sync stream has `overtaken` the
 * response: the stream's state is newer, and may lack an object deleted
 * since (SYNC-G-303).
 *
 * Endpoints that deliver personal data (notifications) bypass this path
 * and route through rawApi + an explicit pool.importObjects(Scope.personal()).
 */
export function processPoolResponse(
  data: unknown,
  scope?: Scope,
  // Stryker disable next-line ArrowFunction: undefined is as falsy as false
  overtaken: (serverScope: string) => boolean = () => false
): void {
  if (!data || typeof data !== 'object') return

  const pool = useObjectPoolStore()
  const resolvedScope = scope ?? defaultScope()

  if (
    'objects' in data &&
    Array.isArray((data as { objects: unknown }).objects)
  ) {
    const objects = (data as { objects: PoolObject[] }).objects
    const placed = objectScopesOf(data)
    const unplaced: PoolObject[] = []
    for (const object of objects) {
      const scopes = placed.get(object.id)
      if (scopes) {
        for (const { scope, named } of scopes) {
          if (!overtaken(named)) {
            pool.importObjects([object], { scope })
          }
        }
      } else {
        unplaced.push(object)
      }
    }
    if (resolvedScope) {
      if (!overtaken(resolvedScope)) {
        pool.importObjects(unplaced, { scope: resolvedScope })
      }
    } else if (unplaced.length > 0) {
      // No active workspace and no explicit scope — dropping the payload
      // silently would hide bugs (e.g. a REST call firing before
      // initialization completes). Log so this doesn't disappear.
      console.warn(
        `[processPoolResponse] dropping ${unplaced.length} pool object(s): no workspace scope available`
      )
    }
  }

  if (
    'deleted' in data &&
    Array.isArray((data as { deleted: unknown }).deleted)
  ) {
    for (const item of (data as { deleted: DeletedObject[] }).deleted) {
      pool.remove(item.objectType, item.id)
    }
  }
}

function defaultScope(): Scope | null {
  const wsId = useWorkspaceStore().currentWorkspaceId
  return wsId ? Scope.workspace(wsId) : null
}

// A scope an object goes in, and the server's name for it
type PlacedIn = { scope: Scope; named: string }

// Where a mutation's response says the server changed each object it
// returns (SYNC-G-315), by object id. An object changed only in another
// member's own scope, which this user's streams never bring, goes nowhere
function objectScopesOf(data: object): Map<string, PlacedIn[]> {
  const userId = useAuthStore().currentUserId
  const placed = new Map<string, PlacedIn[]>()
  const named = (data as { objectScopes?: Record<string, string[]> })
    .objectScopes
  for (const [id, rawScopes] of Object.entries(named ?? {})) {
    const scopes: PlacedIn[] = []
    let elsewhere = false
    for (const raw of rawScopes) {
      const scope = Scope.fromServer(raw)
      if (scope === Scope.personal() && raw !== `user:${userId}`) {
        elsewhere = true
      } else if (scope) {
        scopes.push({ scope, named: raw })
      }
    }
    if (scopes.length > 0 || elsewhere) {
      placed.set(id, scopes)
    }
  }
  return placed
}
