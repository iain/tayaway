import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { STORAGE_NAMES } from '@/api/storageNames'
import { watchForAccountChange } from './accountWatch'

const mocks = vi.hoisted(() => ({
  auth: { currentUserId: 'alice' as string | null },
  restartPage: vi.fn(async () => {}),
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }))
vi.mock('@/api/restartPage', () => ({ restartPage: mocks.restartPage }))

const OWNER = STORAGE_NAMES.queueOwnerKey

describe('watchForAccountChange', () => {
  let stop: () => void

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    localStorage.setItem(OWNER, 'alice')
    mocks.auth.currentUserId = 'alice'
    stop = watchForAccountChange()
  })

  afterEach(() => {
    stop()
  })

  // What another tab does reaches this one as an event, after the fact
  function anotherTabSets(key: string, value: string): void {
    localStorage.setItem(key, value)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
  }

  function anotherTabClears(): void {
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  }

  function show(): void {
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('[SYNC-G-106] starts the page again when someone else signs in from another tab', () => {
    anotherTabSets(OWNER, 'bob')

    expect(mocks.restartPage).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-106] starts the page again when another tab signs out', () => {
    anotherTabClears()

    expect(mocks.restartPage).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-108] starts the page again when their session expired in another tab', () => {
    anotherTabSets(STORAGE_NAMES.sessionEndedKey, 'now')

    expect(mocks.restartPage).toHaveBeenCalledOnce()
  })

  it('starts the page again only once', () => {
    anotherTabClears()
    anotherTabSets(OWNER, 'bob')

    expect(mocks.restartPage).toHaveBeenCalledOnce()
  })

  it('[SYNC-G-106] notices a change it was told nothing about, as a frozen tab, once it shows', () => {
    localStorage.setItem(OWNER, 'bob')

    show()

    expect(mocks.restartPage).toHaveBeenCalledOnce()
  })

  it('goes on while the storage is still its own', () => {
    anotherTabSets(OWNER, 'alice')
    anotherTabSets('current_workspace_id', 'ws-2')
    show()

    expect(mocks.restartPage).not.toHaveBeenCalled()
  })

  it('leaves a page without a user alone, such as the login page', () => {
    mocks.auth.currentUserId = null

    anotherTabClears()
    anotherTabSets(OWNER, 'bob')
    show()

    expect(mocks.restartPage).not.toHaveBeenCalled()
  })
})
