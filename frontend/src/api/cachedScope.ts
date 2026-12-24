import { loadMeta, loadObjectsByType, type StoredCursor } from '@/api/poolDb'
import type { Scope } from '@/api/scope'
import { OBJECT_TYPES, type PoolObject } from '@/types/pool'

export interface StoredSync {
  syncedAt: string | undefined
  cursor: StoredCursor | undefined
}

// Hands over a scope's cached objects type by type, so the browser can paint
// in between, and returns the sync state they were stored with: null once
// `overtaken`, or when the cache can't be read.
//
// The sync state is read first. Objects stored after it are newer than the
// cursor says, and a pull from there brings their changes again, which does
// no harm; a cursor newer than the objects would skip changes (SYNC-G-316).
export async function loadCachedScope(
  scope: Scope,
  overtaken: () => boolean,
  take: (objects: PoolObject[]) => void
): Promise<StoredSync | null> {
  try {
    const { syncedAt, cursors } = await loadMeta()
    for (const type of OBJECT_TYPES) {
      if (overtaken()) return null
      const objects = await loadObjectsByType(scope, type)
      if (overtaken()) return null
      if (objects.length > 0) {
        take(objects)
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
    }
    if (overtaken()) return null
    return { syncedAt: syncedAt.get(scope), cursor: cursors.get(scope) }
  } catch {
    // IndexedDB unavailable: the server sends the scope whole
    return null
  }
}
