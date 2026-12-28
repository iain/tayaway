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
  return (await import('./storageClosed')).queueClosed.value
}

describe('storageClosed', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    sessionStorage.clear()
    localStorage.clear()
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.spyOn(Date, 'now').mockRestore()
  })

  it('is fine while the queue is open', async () => {
    await databases['the command queue']()

    expect(await isClosed()).toBe(false)
  })

  it('[SYNC-G-105] notices that the browser closed the queue', async () => {
    const open = vi.spyOn(indexedDB, 'open')
    await databases['the command queue']()

    forceCloseDatabase(open.mock.results[0]!.value.result)

    await vi.waitFor(async () => expect(await isClosed()).toBe(true))
  })

  it('[SYNC-G-105] notices that the queue could not be opened', async () => {
    await makeUnopenable(STORAGE_NAMES.commandDb)

    await expect(databases['the command queue']()).rejects.toThrow()

    expect(await isClosed()).toBe(true)
  })

  it.each(Object.entries(databases))(
    '%s makes way for a newer version of the app in another tab',
    async (_name, use) => {
      const open = vi.spyOn(indexedDB, 'open')
      await use()
      const name = open.mock.calls[0]![0]

      await new Promise((resolve, reject) => {
        const newer = indexedDB.open(name, 99)
        newer.onsuccess = resolve
        newer.onerror = reject
        newer.onblocked = reject
      })
    }
  )

  describe('when the pool cache closed', () => {
    async function closeCache(): Promise<void> {
      const open = vi.spyOn(indexedDB, 'open')
      const { replaceScope, timesCacheClosed } = await import('./poolDb')
      await replaceScope(Scope.personal(), [makeEvent()])
      const { startReadingCache } = await import('./cachedScope')
      reader = await startReadingCache().begin()
      const closedBefore = timesCacheClosed()
      forceCloseDatabase(open.mock.results[0]!.value.result)
      await vi.waitFor(() =>
        expect(timesCacheClosed()).toBeGreaterThan(closedBefore)
      )
    }
    let reader: { read: (scope: Scope, type: 'event') => Promise<PoolObject[]> }

    it('[SYNC-G-105] opens it again, and tells nobody', async () => {
      await closeCache()

      expect(await cachedEvents()).toHaveLength(1)
      expect(await isClosed()).toBe(false)
    })

    it('does not take it for damaged when a newer version of the app has it', async () => {
      await closeCache()
      await makeUnopenable(STORAGE_NAMES.poolDb)

      await expect(cachedEvents()).rejects.toThrow()

      expect(localStorage.getItem(STORAGE_NAMES.cacheFailedKey)).toBeNull()
    })

    it('[SYNC-G-316] adds nothing to it when the browser emptied it', async () => {
      await closeCache()
      vi.stubGlobal('indexedDB', new IDBFactory())

      const { loadMeta, writeObjects } = await import('./poolDb')
      const scope = Scope.personal()
      await writeObjects(
        [{ kind: 'put', scope, object: makeEvent() }],
        [{ scope, cursor: 'c-1' }]
      )

      expect(await cachedEvents()).toEqual([])
      expect((await loadMeta()).cursors.size).toBe(0)
    })

    it('[SYNC-G-316] stops reading it halfway, as the rest can be gone', async () => {
      await closeCache()

      await expect(reader.read(Scope.personal(), 'event')).rejects.toThrow()
    })

    it('[SYNC-G-106] clears it all the same', async () => {
      await closeCache()

      await (await import('./poolDb')).clearAll()

      expect(await cachedEvents()).toEqual([])
    })
  })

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
      expect(closed.queueFailedAgain.value).toBe(false)
      expect(closed.askingToReload.value).toBe(false)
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

  it('[SYNC-G-106] clearing a pool cache that cannot be opened makes a new one', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
    await makeUnopenable(STORAGE_NAMES.poolDb)

    await (await import('./poolDb')).clearAll()

    expect(await cachedEvents()).toEqual([])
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
    }

    it("[SYNC-G-105] doesn't wait for ever, also after a reload or in another tab", async () => {
      await givesUp()
      startAgain()
      await givesUp()
    })

    it('[SYNC-G-106] fails to clear it, rather than waiting for ever', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      await givesUp()

      const { clearAll } = await import('./poolDb')
      const clearing = expect(clearAll()).rejects.toThrow('Another tab')
      await vi.advanceTimersByTimeAsync(2_000)
      await clearing
    })

    it('[SYNC-G-106] clears it once that tab let go, also without a reload', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      await givesUp()
      held.close()
      vi.useRealTimers()

      await (await import('./poolDb')).clearAll()

      expect(await cachedEvents()).toEqual([])
    })

    it('opens it once that tab let go', async () => {
      await givesUp()
      held.close()
      startAgain()
      vi.useRealTimers()

      expect(await cachedEvents()).toEqual([])
    })

    it('waits for it to finish what it was storing', async () => {
      vi.useRealTimers()
      setTimeout(() => held.close(), 100)

      expect(await cachedEvents()).toEqual([])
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
      startAgain()
      await expect(databases['the pool cache']()).rejects.toThrow('Try again')
      startAgain()
    })

    afterEach(() => {
      vi.mocked(console.warn).mockRestore()
    })

    it('[SYNC-G-105] still has it when the next start can open it', async () => {
      expect(await cachedEvents()).toHaveLength(1)
    })

    it('[SYNC-G-105] starts a new one when the next start cannot open it either', async () => {
      await makeUnopenable(STORAGE_NAMES.poolDb)

      expect(await cachedEvents()).toEqual([])
    })

    it('[SYNC-G-105] starts a new one when the next start opens it but cannot read it', async () => {
      const get = vi.spyOn(IDBObjectStore.prototype, 'get')
      get.mockImplementationOnce(function (this: IDBObjectStore) {
        const reading = this.getAll()
        this.transaction.abort()
        return reading
      })

      expect(await cachedEvents()).toEqual([])
      get.mockRestore()
    })

    it('[SYNC-G-105] keeps it when only a later start cannot open it', async () => {
      await cachedEvents()
      startAgain()
      vi.mocked(indexedDB.open).mockImplementationOnce(() => {
        throw new DOMException('Try again', 'UnknownError')
      })
      await expect(cachedEvents()).rejects.toThrow('Try again')
      startAgain()

      expect(await cachedEvents()).toHaveLength(1)
    })

    it('[SYNC-G-105] keeps it when it fails in two tabs that started together', async () => {
      await cachedEvents()
      const failure = () => {
        throw new DOMException('Try again', 'UnknownError')
      }
      startAgain()
      const open = vi.mocked(indexedDB.open)
      open.mockImplementationOnce(failure)
      await expect(cachedEvents()).rejects.toThrow('Try again')
      startAgain(1_000)
      open.mockImplementationOnce(failure)
      await expect(cachedEvents()).rejects.toThrow('Try again')
      startAgain(1_000)

      expect(await cachedEvents()).toHaveLength(1)
    })

    it('[SYNC-G-105] starts a new one also when the clock was set back meanwhile', async () => {
      localStorage.setItem(
        STORAGE_NAMES.cacheFailedKey,
        String(Date.now() + 60_000)
      )
      await makeUnopenable(STORAGE_NAMES.poolDb)

      expect(await cachedEvents()).toEqual([])
    })

    it('goes on without one when another tab keeps one that cannot be opened', async () => {
      const held = await openNewer(STORAGE_NAMES.poolDb)

      await expect(cachedEvents()).rejects.toThrow()

      held.close()
    })
  })
})

// Of the app, in this tab or a new one
function startAgain(afterMs = 60_000): void {
  vi.resetModules()
  const later = Date.now() + afterMs
  vi.spyOn(Date, 'now').mockImplementation(() => later)
}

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
