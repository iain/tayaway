import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { RouteLocationRaw } from 'vue-router'
import { useEventActions } from '@/composables/useEventActions'
import router, {
  authGuard,
  isChunkLoadError,
  pendingUpdateGuard,
} from './index'
import {
  hasPendingUpdate,
  applyPendingUpdate,
  reloadAt,
} from '@/api/autoUpdate'

vi.mock('@/api/autoUpdate', () => ({
  hasPendingUpdate: vi.fn(() => false),
  applyPendingUpdate: vi.fn(),
  reloadAt: vi.fn(),
}))

const auth = vi.hoisted(() => ({
  initialize: vi.fn(),
  isAuthenticated: false,
  signedInElsewhere: false,
  sessionExpired: false,
}))
vi.mock('@/stores', () => ({ useAuthStore: () => auth }))

describe('isChunkLoadError', () => {
  it('returns true for TypeError with a chunk-load message', () => {
    expect(
      isChunkLoadError(
        new TypeError(
          'Failed to fetch dynamically imported module: https://example.com/assets/chunk-abc.js'
        )
      )
    ).toBe(true)
  })

  it('returns false for TypeError with an unrelated message', () => {
    expect(
      isChunkLoadError(new TypeError('Cannot read properties of undefined'))
    ).toBe(false)
  })

  it('returns true for "Failed to fetch dynamically imported module" errors', () => {
    const error = new Error(
      'Failed to fetch dynamically imported module: https://example.com/assets/EventPage-abc123.js'
    )
    expect(isChunkLoadError(error)).toBe(true)
  })

  it('returns true for "Loading chunk" errors', () => {
    const error = new Error('Loading chunk 42 failed.')
    expect(isChunkLoadError(error)).toBe(true)
  })

  it('returns false for unrelated runtime errors', () => {
    expect(
      isChunkLoadError(new Error('Cannot read properties of undefined'))
    ).toBe(false)
  })

  it('returns false for non-Error values', () => {
    expect(isChunkLoadError('string error')).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
    expect(isChunkLoadError(42)).toBe(false)
  })
})

describe('pendingUpdateGuard', () => {
  beforeEach(() => {
    vi.mocked(hasPendingUpdate).mockReturnValue(false)
    vi.mocked(applyPendingUpdate).mockClear()
  })

  it('lets navigation proceed when no update is pending', () => {
    const to = router.resolve('/events/42')
    expect(pendingUpdateGuard(to)).toBeUndefined()
    expect(applyPendingUpdate).not.toHaveBeenCalled()
  })

  it('cancels navigation and hard-loads the target when an update is pending', () => {
    vi.mocked(hasPendingUpdate).mockReturnValue(true)

    const to = router.resolve('/events/42')
    expect(pendingUpdateGuard(to)).toBe(false)
    expect(applyPendingUpdate).toHaveBeenCalledExactlyOnceWith('/events/42')
  })

  it('stays on the page when only the query changes, as a filter does', () => {
    vi.mocked(hasPendingUpdate).mockReturnValue(true)

    const to = router.resolve('/tasks?assigned=me')
    const from = router.resolve('/tasks')
    expect(pendingUpdateGuard(to, from)).toBeUndefined()
    expect(applyPendingUpdate).not.toHaveBeenCalled()
  })
})

describe('authGuard', () => {
  beforeEach(() => {
    auth.isAuthenticated = false
    auth.signedInElsewhere = false
    auth.sessionExpired = false
    vi.mocked(reloadAt).mockClear()
  })

  it('sends someone signed out to the login page', async () => {
    expect(await authGuard(router.resolve('/tasks'))).toEqual({ name: 'login' })
  })

  it('[SYNC-G-108] says so on the login page when the session expired', async () => {
    auth.sessionExpired = true

    expect(await authGuard(router.resolve('/tasks'))).toEqual({
      name: 'login',
      query: { reason: 'session_revoked' },
    })
  })

  it('sends someone signed in home from the login page', async () => {
    auth.isAuthenticated = true

    expect(await authGuard(router.resolve('/login'))).toEqual({ name: 'home' })
  })

  it('[SYNC-G-115] loads the page asked for afresh when someone signed in elsewhere', async () => {
    auth.signedInElsewhere = true

    void authGuard(router.resolve('/events/42'))

    await vi.waitFor(() =>
      expect(reloadAt).toHaveBeenCalledExactlyOnceWith('/events/42')
    )
  })
})

describe('chunk reload guard', () => {
  const reloadKey = 'chunk_load_error_reloaded'
  let reloadSpy: ReturnType<typeof vi.fn>

  function runGuard(error: unknown) {
    if (!isChunkLoadError(error)) return
    if (sessionStorage.getItem(reloadKey)) return
    sessionStorage.setItem(reloadKey, '1')
    window.location.reload()
  }

  beforeEach(() => {
    sessionStorage.removeItem(reloadKey)
    reloadSpy = vi.fn()
    vi.stubGlobal('location', { reload: reloadSpy })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    sessionStorage.removeItem(reloadKey)
  })

  it('reloads on first chunk load error', () => {
    runGuard(
      new TypeError(
        'Failed to fetch dynamically imported module: https://example.com/chunk.js'
      )
    )
    expect(reloadSpy).toHaveBeenCalledOnce()
  })

  it('does not reload a second time when guard key is already set', () => {
    sessionStorage.setItem(reloadKey, '1')
    runGuard(
      new TypeError(
        'Failed to fetch dynamically imported module: https://example.com/chunk.js'
      )
    )
    expect(reloadSpy).not.toHaveBeenCalled()
  })

  it('does not reload for non-chunk errors', () => {
    runGuard(new Error('Unrelated error'))
    expect(reloadSpy).not.toHaveBeenCalled()
  })
})

describe('routes', () => {
  it('resolves /chores to the chores route', () => {
    expect(router.resolve('/chores').name).toBe('chores')
  })
})

it('still starts a new event at the old address, in the workspace it names', () => {
  const old = router.resolve('/events/new?workspace=ws-2')
  const redirect = old.matched.at(-1)!.redirect as (
    to: typeof old
  ) => RouteLocationRaw

  expect(redirect(old)).toEqual({
    path: '/events',
    query: { workspace: 'ws-2' },
  })
  expect(useEventActions().pendingNewEvent.value).toBe(true)
})
