import {
  claimCopy,
  loadMeta,
  loadObjectsByType,
  storedCopy,
  timesCacheClosed,
  type SyncState,
} from '@/api/poolDb'
import type { Scope } from '@/api/scope'
import {
  offPoolChange,
  onPoolChange,
  type PoolChange,
} from '@/stores/objectPool'
import {
  OBJECT_TYPES,
  PRIORITY_TYPES,
  type ObjectType,
  type PoolObject,
} from '@/types/pool'
import { isNewer } from '@/utils/timestamps'

// What the app shell needs first, so it can render at once
const LOADING_ORDER = new Set([...PRIORITY_TYPES, ...OBJECT_TYPES])

// Reads the cache, leaving out what was removed since it started, such as a
// refused creation. Listens for that until stopped. Fails once the cache
// closed: opened again, it can be without the objects that go with a cursor
// already read.
export function startReadingCache() {
  const closedBefore = timesCacheClosed()
  // Per object up to which version, or 'all'
  const removed = new Map<Scope, Map<string, string>>()

  function leaveOut(id: string, scopes: Scope[], upTo: string): void {
    for (const scope of scopes) {
      const versions = removed.get(scope) ?? new Map<string, string>()
      removed.set(scope, versions.set(id, upTo))
    }
  }

  function isLeftOut(scope: Scope, { id, updatedAt }: PoolObject): boolean {
    const upTo = removed.get(scope)?.get(id)
    // Stryker disable next-line BlockStatement: no answer reads as false too
    if (upTo === undefined) {
      return false
    } else {
      // Stryker disable next-line ConditionalExpression,StringLiteral: 'all' sorts after any time
      return upTo === 'all' || !isNewer(updatedAt, upTo)
    }
  }

  function listen(change: PoolChange): void {
    if (change.type === 'remove') {
      leaveOut(change.id, change.scopes, 'all')
    } else if (change.type === 'acceptDeletion') {
      for (const { object, scopes } of change.removed) {
        leaveOut(object.id, scopes, object.updatedAt)
      }
    }
  }
  onPoolChange(listen)

  // The sync state comes before any object. Objects stored after it are newer
  // than the cursor says, and a pull from there brings their changes again,
  // which does no harm; a cursor newer than the objects would skip changes
  // (SYNC-G-316).
  async function begin() {
    const { copies, syncedAt, cursors } = await loadMeta()

    async function read(scope: Scope, type: ObjectType): Promise<PoolObject[]> {
      const stored = await loadObjectsByType(scope, type)
      if (timesCacheClosed() !== closedBefore) {
        // Stryker disable next-line StringLiteral: nobody reads it
        throw new Error('The cache closed while it was read')
      }
      return stored.filter((object) => !isLeftOut(scope, object))
    }

    // Hands over the cached objects type by type, so the browser can paint in
    // between, and returns the sync states they were stored with. Leaves out a
    // scope once it is overtaken: then the server was first, or the user has
    // gone elsewhere.
    async function load(
      scopes: Scope[],
      isOvertaken: (scope: Scope) => boolean,
      take: (scope: Scope, objects: PoolObject[]) => void
    ): Promise<SyncState[]> {
      for (const scope of scopes.filter((scope) => !isOvertaken(scope))) {
        try {
          await claimCopy(scope, copies.get(scope), cursors.get(scope))
        } catch (error) {
          // Such as on a full disk: it can still be shown
          // Stryker disable next-line StringLiteral: logging only
          console.warn('Failed to claim a stored copy', error)
        }
      }
      for (const type of LOADING_ORDER) {
        for (const scope of scopes) {
          if (!isOvertaken(scope)) {
            const objects = await read(scope, type)
            if (!isOvertaken(scope) && objects.length > 0) {
              take(scope, objects)
              // Stryker disable next-line all: for the browser, no outcome depends on it
              await new Promise<void>((resolve) => setTimeout(resolve, 0))
            }
          }
        }
      }
      const syncStates: SyncState[] = []
      for (const scope of scopes) {
        // Another tab can have replaced the copy halfway, and then this is a
        // mix of two, which no cursor describes
        let cursor: string | null | undefined
        const copy = await storedCopy(scope).catch(() => null)
        if (copy === copies.get(scope)) {
          cursor = cursors.get(scope)
        }
        syncStates.push({ scope, syncedAt: syncedAt.get(scope), cursor })
      }
      return syncStates.filter(({ scope }) => !isOvertaken(scope))
    }

    return { read, load }
  }

  return { begin, stop: () => offPoolChange(listen) }
}
