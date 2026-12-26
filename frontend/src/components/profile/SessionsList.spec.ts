import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { rawApi } from '@/api/client'
import { sendWithoutUndo } from '@/api/afterUndo'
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
    vi.useFakeTimers()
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

  afterEach(async () => {
    await sendWithoutUndo()
    vi.useRealTimers()
  })

  async function revokePhone() {
    const list = mount(SessionsList)
    await flushPromises()
    await list
      .findAll('button')
      .find((button) => button.text() === 'Revoke')!
      .trigger('click')
    return list
  }

  function revoked(): string[] {
    return remove.mock.calls.map(([path]) => path)
  }

  it('revokes a session once Undo is no longer offered', async () => {
    const list = await revokePhone()
    expect(list.text()).not.toContain('Android')
    expect(revoked()).toEqual([])

    await vi.advanceTimersByTimeAsync(4000)

    expect(revoked()).toEqual(['/auth/sessions/phone'])
  })

  it('puts the session back on Undo', async () => {
    const list = await revokePhone()

    void useNotificationsStore().notifications[0]!.action!()
    await vi.advanceTimersByTimeAsync(4000)

    expect(list.text()).toContain('Android')
    expect(revoked()).toEqual([])
  })

  it('revokes at once when you leave the page', async () => {
    const list = await revokePhone()

    list.unmount()

    expect(revoked()).toEqual(['/auth/sessions/phone'])
  })

  it('still revokes the one you chose when revoking all others fails', async () => {
    const list = await revokePhone()
    remove.mockImplementation((path) => {
      if (path === '/auth/sessions') {
        return Promise.reject(new Error('Failed'))
      } else {
        return Promise.resolve({ data: undefined as never, status: 200 })
      }
    })

    await (
      list.vm as unknown as { endAllOtherSessions: () => Promise<void> }
    ).endAllOtherSessions()

    expect(revoked()).toEqual(['/auth/sessions/phone', '/auth/sessions'])
  })
})
