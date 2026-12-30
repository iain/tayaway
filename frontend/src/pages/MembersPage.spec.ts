import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import { stubSynced } from '@/test/stubSynced'
import { makeMember, makeWorkspace, seedPool } from '@/test/factories'
import MembersPage from './MembersPage.vue'

const RouterLinkStub = {
  props: ['to'],
  template: '<a :href="to"><slot /></a>',
}

function mountPage() {
  return mount(MembersPage, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

let pool: ReturnType<typeof useObjectPoolStore>

// The directory is for everyone: who's in the group and how to reach them.
// Anything that changes the roster belongs to the workspace's settings.
describe('MembersPage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    pool = useObjectPoolStore()
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
    vi.spyOn(useWebSocketStore(), 'isComplete').mockReturnValue(true)
  })

  it('shows roles as badges, never as editors', () => {
    seedPool(
      pool,
      makeWorkspace({ id: 'ws-1' }),
      makeMember({
        id: 'mem-1',
        role: 'admin',
        permissions: { change_role: { allowed: true } },
      })
    )

    const page = mountPage()

    expect(page.find('[data-testid="member-role-select"]').exists()).toBe(false)
    expect(page.find('[data-testid="member-role"]').text()).toBe('admin')
  })

  it("doesn't call the workspace empty before its members are in", () => {
    vi.spyOn(useWebSocketStore(), 'isComplete').mockReturnValue(false)
    const page = mountPage()

    expect(page.text()).not.toContain('No members yet')
    expect(page.find('[role="status"]').text()).toContain('Loading members')
  })

  it("doesn't take the user's own row for all of them before the rest is in", () => {
    seedPool(pool, makeWorkspace({ id: 'ws-1' }), makeMember({ id: 'mem-1' }))
    vi.spyOn(useWebSocketStore(), 'isComplete').mockReturnValue(false)

    const page = mountPage()

    expect(page.find('[role="status"]').text()).toContain('Loading members')
    // Offline, what the device has may be all there will be
    expect(page.find('[data-testid="member-item-mem-1"]').exists()).toBe(true)
  })

  it('says so, and offers to create one, when the user has no workspace', () => {
    useWorkspaceStore().currentWorkspaceId = null
    stubSynced(true)

    const page = mountPage()

    expect(page.text()).toContain('No workspace')
    expect(page.text()).not.toContain('No members yet')
    expect(page.find('button').text()).toBe('Create a workspace')
  })

  it('offers admins the way across to settings', () => {
    seedPool(
      pool,
      makeWorkspace({
        id: 'ws-1',
        permissions: { manage_members: { allowed: true } },
      }),
      makeMember({ id: 'mem-1' })
    )

    const page = mountPage()

    expect(
      page.find('[data-testid="manage-members-link"]').attributes('href')
    ).toBe('/settings/workspaces/ws-1/members')
  })

  it('offers nothing to a member who cannot manage the roster', () => {
    seedPool(
      pool,
      makeWorkspace({
        id: 'ws-1',
        permissions: {
          manage_members: { allowed: false, reason: 'not_admin_or_owner' },
        },
      }),
      makeMember({ id: 'mem-1' })
    )

    const page = mountPage()

    expect(page.find('[data-testid="manage-members-link"]').exists()).toBe(
      false
    )
  })
})
