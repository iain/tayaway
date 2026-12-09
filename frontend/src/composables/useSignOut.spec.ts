import { describe, it, expect, vi, beforeEach } from 'vitest'

const push = vi.fn()
const logout = vi.fn()
const showError = vi.fn()

vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showError }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

vi.mock('@/stores/auth', async () => {
  const actual =
    await vi.importActual<typeof import('@/stores/auth')>('@/stores/auth')
  return {
    UnsentChangesError: actual.UnsentChangesError,
    SignOutFailedError: actual.SignOutFailedError,
    useAuthStore: () => ({ logout }),
  }
})

import { useSignOut } from './useSignOut'
import { SignOutFailedError, UnsentChangesError } from '@/stores/auth'

describe('useSignOut', () => {
  beforeEach(() => {
    push.mockReset()
    logout.mockReset()
    vi.restoreAllMocks()
  })

  it('signs out and goes to the login page', async () => {
    logout.mockResolvedValue(undefined)

    await useSignOut().signOut()

    expect(push).toHaveBeenCalledWith('/login')
  })

  it('[SYNC-G-106] asks before discarding unsent changes', async () => {
    logout.mockRejectedValueOnce(new UnsentChangesError(2))
    logout.mockResolvedValueOnce(undefined)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)

    await useSignOut().signOut()

    expect(confirm).toHaveBeenCalledWith(
      "2 changes haven't been sent yet. If you sign out now, they will be lost. Sign out anyway?"
    )
    expect(logout).toHaveBeenLastCalledWith({ discardUnsent: true })
    expect(push).toHaveBeenCalledWith('/login')
  })

  it('[SYNC-G-106] says the user is still signed in when the server never heard the sign-out', async () => {
    logout.mockRejectedValueOnce(new UnsentChangesError(2))
    logout.mockRejectedValueOnce(new SignOutFailedError())
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    await useSignOut().signOut()

    expect(showError).toHaveBeenCalledWith(
      "Couldn't reach the server, so you're still signed in and nothing was deleted. Connect to the internet and try again."
    )
    expect(push).not.toHaveBeenCalled()
  })

  it('[SYNC-G-106] stays signed in when the user keeps their changes', async () => {
    logout.mockRejectedValueOnce(new UnsentChangesError(1))
    vi.spyOn(window, 'confirm').mockReturnValue(false)

    await useSignOut().signOut()

    expect(logout).toHaveBeenCalledOnce()
    expect(push).not.toHaveBeenCalled()
  })
})
