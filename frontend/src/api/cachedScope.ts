import {
  goOnFromStored,
  loadMeta,
  loadObjectsByType,
  timesCacheClosed,
  type SyncState,
} from '@/api/poolDb'
import { writesDone } from '@/api/cacheWrites'
import type { Scope } from '@/api/scope'
import {
  offPoolChange,
  onPoolChange,
  type PoolChange,
} from '@/stores/objectPool'
import { OBJECT_TYPES, type ObjectType, type PoolObject } from '@/types/pool'
import { isNewer } from '@/utils/timestamps'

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
    if (upTo === undefined) {
      return false
    } else {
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

  return {
    async read(scope: Scope, type: ObjectType): Promise<PoolObject[]> {
      const stored = await loadObjectsByType(scope, type)
      if (timesCacheClosed() !== closedBefore) {
        throw new Error('The cache closed while it was read')
      }
      return stored.filter((object) => !isLeftOut(scope, object))
    },
    stop: () => offPoolChange(listen),
  }
}

type CacheReader = ReturnType<typeof startReadingCache>

// Hands over a scope's cached objects type by type, so the browser can paint
// in between, and returns the sync state they were stored with: null once
// `overtaken`, or when the cache can't be read.
//
// The sync state is read first. Objects stored after it are newer than the
// cursor says, and a pull from there brings their changes again, which does
// no harm; a cursor newer than the objects would skip changes (SYNC-G-316).
export async function loadCachedScope(
  cache: CacheReader,
  scope: Scope,
  overtaken: () => boolean,
  take: (objects: PoolObject[]) => void
): Promise<SyncState | null> {
  try {
    await writesDone()
    if (!overtaken()) {
      await goOnFromStored(scope)
    }
    const { syncedAt, cursors } = await loadMeta()
    for (const type of OBJECT_TYPES) {
      if (!overtaken()) {
        const objects = await cache.read(scope, type)
        if (!overtaken() && objects.length > 0) {
          take(objects)
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        }
      }
    }
    if (overtaken()) {
      return null
    } else {
      return {
        scope,
        syncedAt: syncedAt.get(scope),
        cursor: cursors.get(scope),
      }
    }
  } catch {
    // IndexedDB unavailable: the server sends the scope whole
    return null
  }
}
