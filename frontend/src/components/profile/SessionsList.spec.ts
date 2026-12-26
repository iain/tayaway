import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  type VueWrapper,
} from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { rawApi } from '@/api/client'
import { useNotificationsStore } from '@/stores'
import type { Session } from '@/types'
import SessionsList from './SessionsList.vue'

function makeSession(overrides: Partial<Session>): Session {
  return {
    id: 'here',
    current: false,
    browser_name: 'Firefox',
    os_name: 'Linux',
    city: null,
    country: null,
    created_at: '2026-01-01T00:00:00Z',
    expires_at: '2026-02-01T00:00:00Z',
    last_active_at: null,
    ...overrides,
  }
}

enableAutoUnmount(afterEach)

describe('SessionsList', () => {
  const remove = vi.spyOn(rawApi, 'delete')

  beforeEach(() => {
    setActivePinia(createPinia())
    remove.mockReset().mockResolvedValue({ data: undefined, status: 200 })
    vi.spyOn(rawApi, 'get').mockResolvedValue({
      data: {
        sessions: [
          makeSession({ id: 'here', current: true }),
          makeSession({ id: 'phone', os_name: 'Android' }),
        ],
      },
      status: 200,
    })
  })

  async function press(list: VueWrapper, name: string): Promise<void> {
    await list
      .findAll('button')
      .find((button) => button.text() === name)!
      .trigger('click')
    await flushPromises()
  }

  async function mountAndRevoke() {
    const list = mount(SessionsList)
    await flushPromises()
    await press(list, 'Revoke')
    return list
  }

  function shownSessions(list: VueWrapper): string {
    return list.find('ul').text()
  }

  it('asks before it revokes a session', async () => {
    const list = await mountAndRevoke()

    expect(list.find('dialog').text()).toContain('Firefox on Android')
    expect(remove).not.toHaveBeenCalled()

    await press(list, 'Cancel')

    expect(remove).not.toHaveBeenCalled()
    expect(shownSessions(list)).toContain('Android')
  })

  it('takes a session off the list once the server has ended it', async () => {
    let answer = () => {}
    remove.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ data: undefined as never, status: 200 })
      })
    )
    const list = await mountAndRevoke()

    await press(list, 'Revoke session')
    expect(remove).toHaveBeenCalledWith('/auth/sessions/phone', {
      silent: true,
    })
    expect(shownSessions(list)).toContain('Android')

    answer()
    await flushPromises()
    expect(shownSessions(list)).not.toContain('Android')
    expect(list.find('dialog').attributes('open')).toBeUndefined()
  })

  it('keeps the session and says so when it could not be revoked', async () => {
    remove.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const list = await mountAndRevoke()

    await press(list, 'Revoke session')
    expect(list.find('dialog [role="alert"]').exists()).toBe(true)
    expect(shownSessions(list)).toContain('Android')

    await press(list, 'Revoke session')
    expect(shownSessions(list)).not.toContain('Android')
  })

  it('takes a session that had already ended off the list', async () => {
    remove.mockRejectedValue({ status: 404, message: 'Session not found' })
    const list = await mountAndRevoke()

    await press(list, 'Revoke session')

    expect(shownSessions(list)).not.toContain('Android')
  })

  it('still says that revoking failed once you have left the page', async () => {
    let fail = () => {}
    remove.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = () => reject(new TypeError('Failed to fetch'))
      })
    )
    const list = await mountAndRevoke()
    await press(list, 'Revoke session')

    list.unmount()
    fail()
    await flushPromises()

    expect(useNotificationsStore().notifications).toMatchObject([
      { type: 'error' },
    ])
  })

  it("can't revoke while offline", async () => {
    const list = await mountAndRevoke()
    window.dispatchEvent(new Event('offline'))
    await flushPromises()

    await press(list, 'Revoke session')
    window.dispatchEvent(new Event('online'))

    expect(remove).not.toHaveBeenCalled()
    expect(list.find('dialog').text()).toContain('needs a connection')
  })

  it('asks before it logs out all others, and says when that fails', async () => {
    remove.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const list = mount(SessionsList)
    await flushPromises()

    list.vm.askToRevokeOthers()
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()

    await press(list, 'Log out all')
    expect(list.find('dialog [role="alert"]').exists()).toBe(true)
    expect(shownSessions(list)).toContain('Android')

    await press(list, 'Log out all')
    expect(remove).toHaveBeenLastCalledWith('/auth/sessions', { silent: true })
    expect(shownSessions(list)).not.toContain('Android')
    expect(useNotificationsStore().notifications).toMatchObject([
      { message: 'All other sessions revoked' },
    ])
  })
})
