import { describe, it, expect, vi } from 'vitest'

// An in-memory stand-in for the few idb calls these tests reach
const stores = vi.hoisted(() => new Map<string, Map<string, { key: string }>>())

vi.mock('idb', () => {
  function storeApi(name: string) {
    if (!stores.has(name)) stores.set(name, new Map())
    const rows = stores.get(name)!
    return {
      put: (row: { key: string }) => rows.set(row.key, row),
      clear: () => rows.clear(),
      delete: (key: string) => rows.delete(key),
      getAll: async () => Array.from(rows.values()),
      index: () => ({ openCursor: async () => null }),
    }
  }
  return {
    openDB: async () => ({
      put: async (name: string, row: { key: string }) =>
        storeApi(name).put(row),
      transaction: (names: string | string[]) => {
        const first = Array.isArray(names) ? names[0]! : names
        return {
          store: storeApi(first),
          objectStore: storeApi,
          done: Promise.resolve(),
        }
      },
    }),
  }
})

import {
  CACHE_VERSION,
  clearServerData,
  loadMeta,
  replaceScope,
  saveCursor,
} from './poolDb'
import { Scope } from './scope'

describe('clearServerData', () => {
  // Startup wipes the whole cache, pending overlays included, when the
  // version is missing; a repair must not leave it missing
  it('keeps the cache version, so the next start keeps pending overlays', async () => {
    stores.set(
      'meta',
      new Map([
        ['cacheVersion', { key: 'cacheVersion', cacheVersion: CACHE_VERSION }],
        ['syncedAt:workspace:ws-1', { key: 'syncedAt:workspace:ws-1' }],
      ])
    )

    await clearServerData()

    const meta = await loadMeta()
    expect(meta.cacheVersion).toBe(CACHE_VERSION)
    expect(meta.syncedAt.size).toBe(0)
  })
})

describe('replaceScope', () => {
  // A first load's core part replaces the scope without a cursor; the old
  // one no longer describes what is stored
  it('forgets the stored cursor when the replace brings none', async () => {
    vi.stubGlobal('IDBKeyRange', { only: (value: unknown) => value })
    const scope = Scope.workspace('ws-1')
    await saveCursor(scope, 'workspace:ws-1', 'cursor-1')

    await replaceScope(scope, [])

    const meta = await loadMeta()
    expect(meta.cursors.get(scope)).toBeUndefined()
    vi.unstubAllGlobals()
  })
})
