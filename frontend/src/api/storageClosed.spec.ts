import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb'
import { STORAGE_NAMES } from './storageNames'
import { Scope } from './scope'
import { makeEvent } from '@/test/factories'
import type { PoolObject } from '@/types/pool'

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
    sessionStorage.clear()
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

  it('[SYNC-G-105] notices that the pool cache could not be opened', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new DOMException('Try again', 'UnknownError')
    })

    await expect(databases['the pool cache']()).rejects.toThrow('Try again')

    expect(await isClosed()).toBe(true)
  })

  // After a rollback. No reload would help.
  it('[SYNC-G-105] starts a new pool cache at once when a newer version made it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await makeUnopenable(STORAGE_NAMES.poolDb)

    expect(await cachedEvents()).toEqual([])

    expect(await isClosed()).toBe(false)
  })

  describe('while a tab with an older version keeps the pool cache open', () => {
    let held: IDBDatabase

    beforeEach(async () => {
      held = await openAt(STORAGE_NAMES.poolDb, 4)
    })

    it("[SYNC-G-105] doesn't wait for ever", async () => {
      await expect(cachedEvents()).rejects.toThrow('Another tab')

      expect(await isClosed()).toBe(true)
      held.close()
    })

    it('waits for it to finish what it was storing', async () => {
      setTimeout(() => held.close(), 100)

      expect(await cachedEvents()).toEqual([])
      expect(await isClosed()).toBe(false)
    })
  })

  describe('after a start that could not open the pool cache', () => {
    beforeEach(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { replaceScope } = await import('./poolDb')
      await replaceScope(Scope.personal(), [makeEvent()])
      vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
        throw new DOMException('Try again', 'UnknownError')
      })
      vi.resetModules()
      await expect(databases['the pool cache']()).rejects.toThrow('Try again')
      vi.resetModules()
    })

    afterEach(() => {
      vi.mocked(console.warn).mockRestore()
    })

    it('[SYNC-G-105] still has it when the next start can open it', async () => {
      expect(await cachedEvents()).toHaveLength(1)
      expect(await isClosed()).toBe(false)
    })

    it('[SYNC-G-105] starts a new one when the next start cannot open it either', async () => {
      await makeUnopenable(STORAGE_NAMES.poolDb)

      expect(await cachedEvents()).toEqual([])
      expect(await isClosed()).toBe(false)
    })

    it('[SYNC-G-105] starts a new one when the next start opens it but cannot read it', async () => {
      const get = vi.spyOn(IDBObjectStore.prototype, 'get')
      get.mockImplementationOnce(function (this: IDBObjectStore) {
        const reading = this.getAll()
        this.transaction.abort()
        return reading
      })

      expect(await cachedEvents()).toEqual([])
      expect(await isClosed()).toBe(false)
      get.mockRestore()
    })

    it('[SYNC-G-105] keeps it when only a later start cannot open it', async () => {
      await cachedEvents()
      vi.resetModules()
      vi.mocked(indexedDB.open).mockImplementationOnce(() => {
        throw new DOMException('Try again', 'UnknownError')
      })
      await expect(cachedEvents()).rejects.toThrow('Try again')
      vi.resetModules()

      expect(await cachedEvents()).toHaveLength(1)
    })

    it('[SYNC-G-105] keeps it when it fails to open in another tab, which has not reloaded yet', async () => {
      sessionStorage.clear()
      vi.mocked(indexedDB.open).mockImplementationOnce(() => {
        throw new DOMException('Try again', 'UnknownError')
      })
      await expect(cachedEvents()).rejects.toThrow('Try again')
      vi.resetModules()

      expect(await cachedEvents()).toHaveLength(1)
    })

    it('[SYNC-G-105] notices that another tab keeps one that cannot be opened', async () => {
      const held = await openNewer(STORAGE_NAMES.poolDb)

      await expect(cachedEvents()).rejects.toThrow()

      expect(await isClosed()).toBe(true)
      held.close()
    })
  })
})

async function cachedEvents(): Promise<PoolObject[]> {
  const { loadObjectsByType } = await import('./poolDb')
  return loadObjectsByType(Scope.personal(), 'event')
}

function openAt(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(name, version)
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = reject
  })
}

// A database newer than this build can't be opened
function openNewer(name: string): Promise<IDBDatabase> {
  return openAt(name, 99)
}

async function makeUnopenable(name: string): Promise<void> {
  const newer = await openNewer(name)
  newer.close()
}
