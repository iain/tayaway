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

  it('[SYNC-G-105] notices that the command queue could not be opened', async () => {
    // A database newer than this build can't be opened
    await new Promise((resolve) => {
      const newer = indexedDB.open(STORAGE_NAMES.commandDb, 99)
      newer.onsuccess = () => resolve(newer.result.close())
    })
    const { count } = await import('./commandDb')

    await expect(count()).rejects.toThrow()

    expect(await isClosed()).toBe(true)
  })
})
