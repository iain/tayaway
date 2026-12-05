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
    }
  }
  return {
    openDB: async () => ({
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

import { CACHE_VERSION, clearServerData, loadMeta } from './poolDb'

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
