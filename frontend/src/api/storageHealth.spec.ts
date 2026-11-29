import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const db = vi.hoisted(() => ({
  marker: undefined as string | undefined,
  writable: true,
}))
vi.mock('@/api/commandDb', () => ({
  getStorageMarker: vi.fn(async () => db.marker),
  setStorageMarker: vi.fn(async (marker: string) => {
    if (!db.writable) throw new Error('QuotaExceededError')
    db.marker = marker
  }),
}))

import { checkStorage } from './storageHealth'

function stubStorage(options: { persisted?: boolean; quota?: number }) {
  vi.stubGlobal('navigator', {
    storage: {
      persisted: vi.fn(async () => false),
      persist: vi.fn(async () => options.persisted ?? true),
      estimate: vi.fn(async () => ({ quota: options.quota ?? 10e9, usage: 0 })),
    },
  })
}

describe('checkStorage', () => {
  beforeEach(() => {
    localStorage.clear()
    db.marker = undefined
    db.writable = true
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-105] asks for persistent storage', async () => {
    stubStorage({ persisted: true })

    const health = await checkStorage()

    expect(health.persisted).toBe(true)
    expect(navigator.storage.persist).toHaveBeenCalled()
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

  it('is not fooled by an expired session, which keeps storage but clears localStorage', async () => {
    stubStorage({})
    await checkStorage()
    localStorage.clear()

    expect((await checkStorage()).lost).toBe(false)
  })
})
