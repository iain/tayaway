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

  it.each([
    ['the command queue', STORAGE_NAMES.commandDb],
    ['the pool cache', STORAGE_NAMES.poolDb],
  ] as const)(
    '[SYNC-G-105] notices that %s could not be opened',
    async (database, name) => {
      await makeUnopenable(name)

      await expect(databases[database]()).rejects.toThrow()

      expect(await isClosed()).toBe(true)
    }
  )

  describe('when the queue cannot be opened', () => {
    async function failedAgain(): Promise<boolean> {
      vi.resetModules()
      await databases['the command queue']().catch(() => {})
      return (await import('./storageClosed')).queueFailedAgain.value
    }

    it('[SYNC-G-105] tells whether a reload helped', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      const failOnce = () =>
        open.mockImplementationOnce(() => {
          throw new DOMException('Try again', 'UnknownError')
        })

      failOnce()
      expect(await failedAgain()).toBe(false)
      failOnce()
      expect(await failedAgain()).toBe(true)
      expect(await failedAgain()).toBe(false)
      failOnce()
      expect(await failedAgain()).toBe(false)
    })

    it('[SYNC-G-105] counts one that closed under the page too', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      expect(await failedAgain()).toBe(false)
      forceCloseDatabase(open.mock.results[0]!.value.result)
      await vi.waitFor(async () => expect(await isClosed()).toBe(true))
      await makeUnopenable(STORAGE_NAMES.commandDb)

      expect(await failedAgain()).toBe(true)
    })

    it('[SYNC-G-105] says so where sessionStorage cannot be used either', async () => {
      const blocked = () => {
        throw new DOMException('Blocked', 'SecurityError')
      }
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
      await makeUnopenable(STORAGE_NAMES.commandDb)

      await failedAgain()

      expect(await isClosed()).toBe(true)
      vi.restoreAllMocks()
    })

    it('[SYNC-G-105] counts one that opens but cannot be read', async () => {
      const count = vi.spyOn(IDBObjectStore.prototype, 'count')
      count.mockImplementationOnce(() => {
        throw new DOMException('Damaged', 'UnknownError')
      })

      await failedAgain()

      expect(await isClosed()).toBe(true)
      count.mockRestore()
    })

    it('[SYNC-G-105] offers a reload first when it closes while it is first read', async () => {
      const open = vi.spyOn(indexedDB, 'open')
      const count = vi.spyOn(IDBObjectStore.prototype, 'count')
      count.mockImplementationOnce(() => {
        const queue: IDBDatabase = open.mock.results[0]!.value.result
        queue.dispatchEvent(new Event('versionchange'))
        throw new DOMException('Closed', 'InvalidStateError')
      })

      expect(await failedAgain()).toBe(false)
      expect(await isClosed()).toBe(true)
      count.mockRestore()
    })

    it('[SYNC-G-106] clearing it makes a new one, which can be used at once', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      await makeUnopenable(STORAGE_NAMES.commandDb)
      await failedAgain()

      const { clearAll, count } = await import('./commandDb')
      await clearAll()

      expect(await count()).toBe(0)
      const closed = await import('./storageClosed')
      expect(closed.queueClosed.value).toBe(false)
      expect(closed.storageClosed.value).toBe(false)
      expect(closed.queueFailedAgain.value).toBe(false)
      expect(closed.askingToReload.value).toBe(false)
    })

    it('[SYNC-G-106] a new one does not hide that the pool cache is closed', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      await makeUnopenable(STORAGE_NAMES.commandDb)
      await failedAgain()
      const closed = await import('./storageClosed')
      closed.noteCacheClosed()

      await (await import('./commandDb')).clearAll()

      expect(closed.queueClosed.value).toBe(false)
      expect(closed.storageClosed.value).toBe(true)
    })

    it('says so when another tab keeps it from being deleted', async () => {
      const held = await openNewer(STORAGE_NAMES.commandDb)

      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      const { clearAll } = await import('./commandDb')
      await expect(clearAll()).rejects.toThrow('Another tab')
      expect(await isClosed()).toBe(true)

      held.close()
    })
  })

  describe('while a tab with an older version keeps the pool cache open', () => {
    let held: IDBDatabase

    beforeEach(async () => {
      held = await openAt(STORAGE_NAMES.poolDb, 4)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    afterEach(() => {
      vi.useRealTimers()
      held.close()
    })

    async function givesUp(): Promise<void> {
      const opening = expect(cachedEvents()).rejects.toThrow('Another tab')
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(10_000)
      await opening
      expect(await isClosed()).toBe(true)
    }

    it("[SYNC-G-105] doesn't wait for ever, also after a reload or in another tab", async () => {
      await givesUp()
      vi.resetModules()
      await givesUp()
      sessionStorage.clear()
      vi.resetModules()
      await givesUp()
    })

    it('opens it once that tab let go', async () => {
      await givesUp()
      held.close()
      vi.resetModules()
      vi.useRealTimers()

      expect(await cachedEvents()).toEqual([])
      expect(await isClosed()).toBe(false)
    })

    it('waits for it to finish what it was storing', async () => {
      vi.useRealTimers()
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
