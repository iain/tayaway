import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const db = vi.hoisted(() => ({
  marker: undefined as string | undefined,
  writable: true,
  readable: true,
  // The app dies once the marker is written, before anything else runs
  crashAfterWrite: false,
}))
vi.mock('@/api/commandDb', () => ({
  getStorageMarker: vi.fn(async () => {
    if (!db.readable) throw new Error('InvalidStateError')
    return db.marker
  }),
  setStorageMarker: vi.fn(async (marker: string) => {
    if (!db.writable) throw new Error('QuotaExceededError')
    db.marker = marker
    if (db.crashAfterWrite) await new Promise(() => {})
  }),
}))

import * as fc from 'fast-check'
import { checkStorage } from './storageHealth'

function stubStorage(options: { quota?: number }) {
  vi.stubGlobal('navigator', {
    storage: {
      persisted: vi.fn(async () => false),
      persist: vi.fn(async () => true),
      estimate: vi.fn(async () => ({ quota: options.quota ?? 10e9, usage: 0 })),
    },
  })
}

describe('checkStorage', () => {
  beforeEach(() => {
    localStorage.clear()
    db.marker = undefined
    db.writable = true
    db.readable = true
    db.crashAfterWrite = false
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-105] asks for persistent storage', async () => {
    stubStorage({})

    await checkStorage()

    expect(navigator.storage.persist).toHaveBeenCalled()
  })

  it.each([
    ['is still being asked of the user', () => new Promise<boolean>(() => {})],
    ['fails', () => Promise.reject(new TypeError('not allowed'))],
  ])(
    '[SYNC-G-105] notices a deleted database while persistent storage %s',
    async (_name, persist) => {
      stubStorage({})
      await checkStorage()
      db.marker = undefined
      vi.stubGlobal('navigator', { storage: { persist } })

      expect((await checkStorage()).lost).toBe(true)
    },
    1000
  )

  it('[SYNC-G-105] still watches for a deleted database in a browser without the storage API', async () => {
    vi.stubGlobal('navigator', {})
    await checkStorage()
    db.marker = undefined

    expect(await checkStorage()).toEqual({
      atRisk: false,
      lost: true,
    })
  })

  it('asks for persistent storage in a browser that cannot say whether it has it', async () => {
    vi.stubGlobal('navigator', {
      storage: { persist: vi.fn(async () => true) },
    })

    await checkStorage()

    expect(navigator.storage.persist).toHaveBeenCalled()
  })

  it('takes a quota of exactly the private-browsing size as private browsing no more', async () => {
    stubStorage({ quota: 120e6 })

    expect((await checkStorage()).atRisk).toBe(false)
  })

  it('is healthy on a fresh install', async () => {
    stubStorage({})

    expect(await checkStorage()).toMatchObject({ atRisk: false, lost: false })
  })

  it('[SYNC-G-105] knows offline changes are at risk when it cannot write', async () => {
    stubStorage({})
    db.writable = false

    expect((await checkStorage()).atRisk).toBe(true)
  })

  it('[SYNC-G-105] knows offline changes are at risk with a private-browsing quota', async () => {
    stubStorage({ quota: 20e6 })

    expect((await checkStorage()).atRisk).toBe(true)
  })

  it('[SYNC-G-105] detects that the platform deleted its storage', async () => {
    stubStorage({})
    await checkStorage()
    db.marker = undefined

    expect((await checkStorage()).lost).toBe(true)
  })

  it('[SYNC-G-105] reports a deleted database once, also when it cannot store a new marker', async () => {
    stubStorage({})
    await checkStorage()
    db.marker = undefined
    db.writable = false
    expect((await checkStorage()).lost).toBe(true)

    expect((await checkStorage()).lost).toBe(false)
  })

  it('[SYNC-G-105] does not report a deleted database it could not read', async () => {
    stubStorage({})
    await checkStorage()
    db.readable = false

    expect(await checkStorage()).toMatchObject({ atRisk: true, lost: false })
  })

  it('is not fooled by an expired session, which keeps storage but clears localStorage', async () => {
    stubStorage({})
    await checkStorage()
    localStorage.clear()

    expect((await checkStorage()).lost).toBe(false)
  })

  // Between starts the platform may delete the database (eviction) or the
  // session may end, clearing localStorage; at a start the database may be
  // unreadable, full, or given a private-browsing quota, and the app may
  // die as it stores the marker
  it('[SYNC-G-105 property] reports a deleted database exactly when one was deleted, and storage at risk exactly when it is, over any run of starts', async () => {
    const eventArb = fc.oneof(
      fc.constant({ kind: 'evict' as const }),
      fc.constant({ kind: 'endSession' as const }),
      fc.record({
        kind: fc.constant('start' as const),
        readable: fc.boolean(),
        writable: fc.boolean(),
        smallQuota: fc.boolean(),
        crash: fc.boolean(),
      })
    )
    await fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 30 }), async (events) => {
        localStorage.clear()
        db.marker = undefined
        // What the device holds, as the history knows it: whether the
        // database holds the marker, and whether localStorage remembers
        // one the database held
        let databaseHolds = false
        let remembers = false
        for (const event of events) {
          if (event.kind === 'evict') {
            db.marker = undefined
            databaseHolds = false
          } else if (event.kind === 'endSession') {
            localStorage.clear()
            remembers = false
          } else {
            stubStorage({
              quota: event.smallQuota ? 20e6 : 10e9,
            })
            db.readable = event.readable
            db.writable = event.readable && event.writable
            const canKeep = event.readable && (databaseHolds || db.writable)
            db.crashAfterWrite = event.crash
            if (event.crash && canKeep && !databaseHolds) {
              void checkStorage()
              await new Promise((resolve) => setTimeout(resolve, 0))
              expect(db.marker).toBeDefined()
              databaseHolds = true
            } else {
              const health = await checkStorage()

              expect({ event, health }).toEqual({
                event,
                health: {
                  lost: event.readable && remembers && !databaseHolds,
                  atRisk: event.smallQuota || !canKeep,
                },
              })
              if (canKeep) {
                databaseHolds = true
                remembers = true
              } else if (event.readable) {
                remembers = false
              }
            }
          }
        }
      }),
      { numRuns: 2000 }
    )
  }, 30_000)
})
