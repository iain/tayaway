import { loadMeta, loadObjectsByType, type SyncState } from '@/api/poolDb'
import { writesDone } from '@/api/cacheWrites'
import type { Scope } from '@/api/scope'
import {
  offPoolChange,
  onPoolChange,
  type PoolChange,
} from '@/stores/objectPool'
import { OBJECT_TYPES, type ObjectType, type PoolObject } from '@/types/pool'

// Reads the cache, leaving out what was removed since it started, such as a
// refused creation. Listens for that until stopped.
export function startReadingCache() {
  const removed = new Map<Scope, Set<string>>()

  function listen(change: PoolChange): void {
    if (change.type === 'remove') {
      for (const scope of change.scopes) {
        const ids = removed.get(scope) ?? new Set()
        removed.set(scope, ids.add(change.id))
      }
    }
  }
  onPoolChange(listen)

  return {
    async read(scope: Scope, type: ObjectType): Promise<PoolObject[]> {
      const stored = await loadObjectsByType(scope, type)
      return stored.filter(({ id }) => !removed.get(scope)?.has(id))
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
