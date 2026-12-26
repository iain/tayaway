import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { askingToReload, queueFailedAgain } from '@/api/storageClosed'
import { SignOutFailedError } from '@/stores/auth'
import QueueClosedDialog from './QueueClosedDialog.vue'

const { reload, auth } = vi.hoisted(() => ({
  reload: vi.fn(),
  auth: { isAuthenticated: true, leaveWithoutQueue: vi.fn() },
}))
vi.mock('@/api/restartPage', () => ({ restartPage: reload }))
vi.mock('@/stores/auth', () => ({
  SignOutFailedError: class extends Error {},
  useAuthStore: () => auth,
}))

function button(wrapper: VueWrapper, name: string) {
  return wrapper.findAll('button').find((found) => found.text() === name)
}

describe('QueueClosedDialog', () => {
  beforeEach(() => {
    askingToReload.value = true
    auth.isAuthenticated = true
    auth.leaveWithoutQueue.mockReset()
    reload.mockReset()
  })

  afterEach(() => {
    queueFailedAgain.value = false
    vi.restoreAllMocks()
  })

  it('[SYNC-G-105] asks for a reload, and first offers nothing else', async () => {
    const wrapper = mount(QueueClosedDialog)

    expect(wrapper.text()).toContain("Your changes can't be saved")
    expect(button(wrapper, 'Sign out')).toBeUndefined()
    await button(wrapper, 'Reload')!.trigger('click')

    expect(reload).toHaveBeenCalledOnce()
  })

  it('can be closed, to copy what is still on the page', async () => {
    const wrapper = mount(QueueClosedDialog)
    expect(wrapper.get('dialog').element.open).toBe(true)

    await button(wrapper, 'Close')!.trigger('click')

    expect(wrapper.get('dialog').element.open).toBe(false)
  })

  describe('when a reload did not help', () => {
    beforeEach(() => {
      queueFailedAgain.value = true
    })

    it('[SYNC-G-106] signs out once the user agreed to lose what is unsent', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      const wrapper = mount(QueueClosedDialog)

      await button(wrapper, 'Sign out')!.trigger('click')

      expect(confirm).toHaveBeenCalledWith(
        "This device can't read your saved changes. Any that weren't sent yet will be lost if you sign out."
      )
      expect(auth.leaveWithoutQueue).toHaveBeenCalledOnce()
    })

    it('[SYNC-G-106] deletes nothing when the user did not agree', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false)
      const wrapper = mount(QueueClosedDialog)

      await button(wrapper, 'Sign out')!.trigger('click')

      expect(auth.leaveWithoutQueue).not.toHaveBeenCalled()
    })

    it('says the user is still signed in when the server never heard it', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      auth.leaveWithoutQueue.mockRejectedValue(new SignOutFailedError())
      const wrapper = mount(QueueClosedDialog)

      await button(wrapper, 'Sign out')!.trigger('click')
      await flushPromises()

      expect(wrapper.get('[role="alert"]').text()).toContain(
        "you're still signed in"
      )
    })

    it('offers to delete them when nobody is signed in', async () => {
      auth.isAuthenticated = false
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      const wrapper = mount(QueueClosedDialog)

      await button(wrapper, 'Delete them')!.trigger('click')

      expect(confirm).toHaveBeenCalledWith(
        "This device can't read the changes saved on it. Any that weren't sent yet will be lost if you delete them."
      )
      expect(auth.leaveWithoutQueue).toHaveBeenCalledOnce()
    })
  })
})
