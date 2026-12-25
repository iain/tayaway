import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb'
import { STORAGE_NAMES } from './storageNames'

const databases = {
  'the command queue': async () => {
    const { count } = await import('./commandDb')
    await count()
  },
  'the pool cache': async () => {
    const { loadMeta } = await import('./poolDb')
    await loadMeta()
  },
}

async function isClosed(): Promise<boolean> {
  return (await import('./storageClosed')).storageClosed.value
}

describe('storageClosed', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe.each(Object.entries(databases))('%s', (_name, use) => {
    it('is fine while its database is open', async () => {
      await use()

      expect(await isClosed()).toBe(false)
    })

    it('[SYNC-G-105] notices that the browser closed its database', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      await use()

      forceCloseDatabase(open.mock.results[0]!.value.result)

      await vi.waitFor(async () => expect(await isClosed()).toBe(true))
    })

    it('makes way for a newer version of the app in another tab', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      await use()
      const name = open.mock.calls[0]![0]

      await new Promise((resolve, reject) => {
        const newer = indexedDB.open(name, 99)
        newer.onsuccess = resolve
        newer.onerror = reject
        newer.onblocked = reject
      })

      expect(await isClosed()).toBe(true)
    })
  })

  it('[SYNC-G-901] tells a closed queue from a closed pool cache, without which the app can go on sending', async () => {
    const open = vi.spyOn(indexedDB, 'open')
    await databases['the pool cache']()
    forceCloseDatabase(open.mock.results[0]!.value.result)
    await vi.waitFor(async () => expect(await isClosed()).toBe(true))
    const { queueClosed } = await import('./storageClosed')
    expect(queueClosed.value).toBe(false)

    await databases['the command queue']()
    forceCloseDatabase(open.mock.results[1]!.value.result)

    await vi.waitFor(() => expect(queueClosed.value).toBe(true))
  })

  it('[SYNC-G-105] notices that the command queue could not be opened', async () => {
    await makeUnopenable(STORAGE_NAMES.commandDb)

    await expect(databases['the command queue']()).rejects.toThrow()

    expect(await isClosed()).toBe(true)
  })

  it('[SYNC-G-105] starts a new pool cache when the stored one could not be opened', async () => {
    await makeUnopenable(STORAGE_NAMES.poolDb)

    await databases['the pool cache']()

    expect(await isClosed()).toBe(false)
  })

  it('[SYNC-G-105] notices that another tab keeps a pool cache that could not be opened', async () => {
    const held = await openNewer(STORAGE_NAMES.poolDb)

    await expect(databases['the pool cache']()).rejects.toThrow()

    expect(await isClosed()).toBe(true)
    held.close()
  })
})

// A database newer than this build can't be opened
function openNewer(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const newer = indexedDB.open(name, 99)
    newer.onsuccess = () => resolve(newer.result)
    newer.onerror = reject
  })
}

async function makeUnopenable(name: string): Promise<void> {
  const newer = await openNewer(name)
  newer.close()
}
