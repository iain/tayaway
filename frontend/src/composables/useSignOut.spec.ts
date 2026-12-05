import { describe, it, expect, vi, beforeEach } from 'vitest'

const push = vi.fn()
const logout = vi.fn()

vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

vi.mock('@/stores/auth', async () => {
  const actual =
    await vi.importActual<typeof import('@/stores/auth')>('@/stores/auth')
  return {
    UnsentChangesError: actual.UnsentChangesError,
    useAuthStore: () => ({ logout }),
  }
})

import { useSignOut } from './useSignOut'
import { UnsentChangesError } from '@/stores/auth'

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

  it('[SYNC-G-106] stays signed in when the user keeps their changes', async () => {
    logout.mockRejectedValueOnce(new UnsentChangesError(1))
    vi.spyOn(window, 'confirm').mockReturnValue(false)

    await useSignOut().signOut()

    expect(logout).toHaveBeenCalledOnce()
    expect(push).not.toHaveBeenCalled()
  })
})
