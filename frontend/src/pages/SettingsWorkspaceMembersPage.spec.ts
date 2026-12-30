import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import { useMembersStore } from '@/stores/members'
import { useNotificationsStore } from '@/stores/notifications'
import { queueClosed } from '@/api/storageClosed'
import {
  ChangeNotStoredError,
  useCommandQueueStore,
} from '@/stores/commandQueue'
import InviteMemberModal from '@/components/members/InviteMemberModal.vue'
import {
  makeMember,
  makeWorkspace,
  makeWorkspaceInvite,
  seedPool,
} from '@/test/factories'
import SettingsWorkspaceMembersPage from './SettingsWorkspaceMembersPage.vue'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'ws-2' } }),
}))

let pool: ReturnType<typeof useObjectPoolStore>

// The counterpart to the members directory: this is where the roster is
// actually administered, for any workspace you own — not just the active one.
describe('SettingsWorkspaceMembersPage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    pool = useObjectPoolStore()
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
    vi.spyOn(useWebSocketStore(), 'isComplete').mockReturnValue(true)
  })

  it('administers the workspace in the route, not the active one', async () => {
    seedPool(
      pool,
      makeWorkspace({ id: 'ws-2', name: 'Other Group' }),
      makeMember({ id: 'mem-here', workspaceId: 'ws-1', name: 'Alice' }),
      makeMember({ id: 'mem-there', workspaceId: 'ws-2', name: 'Bob' })
    )

    const page = mount(SettingsWorkspaceMembersPage)
    await flushPromises()

    expect(page.text()).toContain('Bob')
    expect(page.text()).not.toContain('Alice')
  })

  // Inviting from a list of one, an owner would ask people who are in already
  it.each(['member', 'workspaceInvite'])(
    'says it is loading, and offers no invitation, until its %s rows are in',
    (missing) => {
      seedPool(
        pool,
        makeWorkspace({ id: 'ws-2' }),
        makeMember({ id: 'mem-me', workspaceId: 'ws-2' })
      )
      vi.spyOn(useWebSocketStore(), 'isComplete').mockImplementation(
        (scope, type) => scope === 'workspace:ws-2' && type !== missing
      )

      const page = mount(SettingsWorkspaceMembersPage)

      expect(page.find('[role="status"]').text()).toBe('Loading members…')
      expect(
        page.find('[data-testid="workspace-member-mem-me"]').exists()
      ).toBe(true)
      expect(page.find('[data-testid="invite-member-button"]').exists()).toBe(
        false
      )
    }
  )

  it('changes a role through the store', async () => {
    seedPool(
      pool,
      makeWorkspace({ id: 'ws-2' }),
      makeMember({
        id: 'mem-there',
        workspaceId: 'ws-2',
        role: 'member',
        permissions: {
          change_role: { allowed: true },
          availableRoles: ['member', 'admin'],
        },
      })
    )
    const store = useMembersStore()
    const updateMemberRole = vi
      .spyOn(store, 'updateMemberRole')
      .mockResolvedValue({ queued: false, data: {} })

    const page = mount(SettingsWorkspaceMembersPage)
    await page.find('[data-testid="member-role-select"]').setValue('admin')

    expect(updateMemberRole).toHaveBeenCalledWith('mem-there', 'admin')
  })

  it('shows a plain badge for a role that is not ours to change', () => {
    seedPool(
      pool,
      makeWorkspace({ id: 'ws-2' }),
      makeMember({
        id: 'mem-there',
        workspaceId: 'ws-2',
        role: 'owner',
        permissions: {
          change_role: { allowed: false, reason: 'cannot_change_owner' },
        },
      })
    )

    const page = mount(SettingsWorkspaceMembersPage)

    expect(page.find('[data-testid="member-role-select"]').exists()).toBe(false)
    expect(page.find('[data-testid="member-role"]').text()).toBe('owner')
  })

  describe.each([
    [{ queued: false, data: undefined } as const, 'email sent'],
    [{ queued: true } as const, 'will be sent as soon as possible'],
  ])('says what became of an email: %o', (result, outcome) => {
    function mountPage() {
      const store = useMembersStore()
      vi.spyOn(store, 'createInvite').mockResolvedValue(result)
      vi.spyOn(store, 'sendReminder').mockResolvedValue(result)
      seedPool(
        pool,
        makeWorkspace({ id: 'ws-2' }),
        makeWorkspaceInvite({
          id: 'invite-1',
          workspaceId: 'ws-2',
          createdAt: '2020-01-01T00:00:00Z',
          expiresAt: '2099-01-01T00:00:00Z',
          permissions: { remind: { allowed: true } },
        })
      )
      return mount(SettingsWorkspaceMembersPage)
    }

    it('an invitation', async () => {
      const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
      const page = mountPage()

      page
        .findComponent(InviteMemberModal)
        .vm.$emit('save', 'Bob', 'bob@example.com')
      await flushPromises()

      expect(showInfo).toHaveBeenCalledWith(`Invitation ${outcome}`)
    })

    it('a reminder', async () => {
      const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
      const page = mountPage()

      await page
        .findAll('button')
        .find((button) => button.text() === 'Send reminder')!
        .trigger('click')
      await flushPromises()

      expect(showInfo).toHaveBeenCalledWith(`Reminder ${outcome}`)
    })
  })

  it.each(['Send reminder', 'Cancel invitation'])(
    'leaves it to the general message when this device can’t store “%s”',
    async (label) => {
      const notStored = new ChangeNotStoredError(new Error('Disk full'))
      vi.spyOn(useCommandQueueStore(), 'enqueue').mockRejectedValue(notStored)
      const showError = vi.spyOn(useNotificationsStore(), 'showError')
      seedPool(
        pool,
        makeWorkspace({ id: 'ws-2' }),
        makeWorkspaceInvite({
          id: 'invite-1',
          workspaceId: 'ws-2',
          createdAt: '2020-01-01T00:00:00Z',
          expiresAt: '2099-01-01T00:00:00Z',
          permissions: {
            remind: { allowed: true },
            cancel: { allowed: true },
          },
        })
      )

      const page = mount(SettingsWorkspaceMembersPage)
      await flushPromises()
      // There's no IndexedDB here, and a closed queue has its own dialog
      queueClosed.value = false
      await page
        .findAll('button')
        .find((button) => button.text() === label)!
        .trigger('click')
      await flushPromises()

      expect(showError).toHaveBeenCalledTimes(1)
    }
  )
})
