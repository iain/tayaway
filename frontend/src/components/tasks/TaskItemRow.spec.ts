import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import TaskItemRow from './TaskItemRow.vue'
import TaskAssigneeDialog from './TaskAssigneeDialog.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { makeMember, makeWorkspace, seedPool } from '@/test/factories'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import type { PoolTaskItem } from '@/types/pool'

function mkItem(overrides: Partial<PoolTaskItem> = {}): PoolTaskItem {
  return {
    id: 'item-1',
    objectType: 'taskItem',
    taskListId: 'list-1',
    userId: 'user-1',
    content: 'Buy milk',
    completedAt: null,
    position: 1,
    due: null,
    showWithoutTime: false,
    assigneeUserId: null,
    completedByUserId: null,
    recurrenceRules: null,
    repeatFrom: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function mountRow(item: PoolTaskItem = mkItem()) {
  return mount(TaskItemRow, { props: { item } })
}

describe('TaskItemRow', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  describe('checkbox', () => {
    it('emits toggle when the checkbox changes, without entering edit mode', async () => {
      const wrapper = mountRow()
      await wrapper.get('input[type="checkbox"]').setValue(true)

      expect(wrapper.emitted('toggle')).toBeTruthy()
      expect(
        wrapper.find('[data-testid="task-item-edit-input"]').exists()
      ).toBe(false)
    })
  })

  describe('tap to edit', () => {
    it('shows the content as text (not an input) by default', () => {
      const wrapper = mountRow()
      expect(wrapper.get('[data-testid="task-item-content"]').text()).toBe(
        'Buy milk'
      )
      expect(
        wrapper.find('[data-testid="task-item-edit-input"]').exists()
      ).toBe(false)
    })

    it('swaps to an input pre-filled with the content when tapped', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      expect((input.element as HTMLInputElement).value).toBe('Buy milk')
    })

    it('emits edit with the trimmed new content on Enter', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.setValue('  Buy oat milk  ')
      await input.trigger('keyup.enter')

      expect(wrapper.emitted('edit')).toBeTruthy()
      expect(wrapper.emitted('edit')![0]).toEqual([
        expect.objectContaining({ id: 'item-1' }),
        'Buy oat milk',
      ])
      // leaves edit mode
      expect(
        wrapper.find('[data-testid="task-item-edit-input"]').exists()
      ).toBe(false)
    })

    it('commits on blur', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.setValue('Buy oat milk')
      await input.trigger('blur')

      expect(wrapper.emitted('edit')![0]).toEqual([
        expect.objectContaining({ id: 'item-1' }),
        'Buy oat milk',
      ])
    })

    it('does not emit edit when the content is unchanged', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.trigger('keyup.enter')

      expect(wrapper.emitted('edit')).toBeFalsy()
    })

    it('does not emit edit when the value only differs by surrounding whitespace', async () => {
      // Stored content has leading/trailing space; opening and closing the
      // editor without real changes must not fire a no-op rewrite.
      const wrapper = mountRow(mkItem({ content: '  Buy milk  ' }))
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.trigger('keyup.enter')

      expect(wrapper.emitted('edit')).toBeFalsy()
    })

    it('cancels the edit instead of committing when the item menu opens mid-edit', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.setValue('Buy oat milk')

      // Opening the menu cancels the edit before the input's blur can commit,
      // so no spurious content update races the action picked from the menu.
      const menuTrigger = wrapper.get('[data-testid="item-menu-button"]')
      await menuTrigger.trigger('mousedown')
      await input.trigger('blur')
      await menuTrigger.trigger('click')
      await wrapper.get('[data-testid="delete-item-button"]').trigger('click')

      expect(wrapper.emitted('edit')).toBeFalsy()
      expect(wrapper.emitted('delete')).toBeTruthy()
    })

    it('does not emit edit when cleared to empty', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.setValue('   ')
      await input.trigger('keyup.enter')

      expect(wrapper.emitted('edit')).toBeFalsy()
    })

    it('cancels on Escape without emitting', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      const input = wrapper.get('[data-testid="task-item-edit-input"]')
      await input.setValue('changed')
      await input.trigger('keyup.escape')

      expect(wrapper.emitted('edit')).toBeFalsy()
      expect(
        wrapper.find('[data-testid="task-item-edit-input"]').exists()
      ).toBe(false)
      // original text restored
      expect(wrapper.get('[data-testid="task-item-content"]').text()).toBe(
        'Buy milk'
      )
    })
  })

  describe('item menu', () => {
    it('emits delete when Delete item is picked from the menu', async () => {
      const wrapper = mountRow()
      await wrapper.get('[data-testid="item-menu-button"]').trigger('click')
      await wrapper.get('[data-testid="delete-item-button"]').trigger('click')

      expect(wrapper.emitted('delete')).toBeTruthy()
      expect(wrapper.emitted('delete')![0]).toEqual([
        expect.objectContaining({ id: 'item-1' }),
      ])
    })

    it('shows who added the item and when', async () => {
      seedPool(
        useObjectPoolStore(),
        makeMember({ userId: 'user-1', name: 'Alice' })
      )
      const wrapper = mountRow(
        mkItem({ createdAt: '2026-07-10T09:30:00.000Z' })
      )
      await wrapper.get('[data-testid="item-menu-button"]').trigger('click')

      const meta = wrapper.get('[data-testid="action-menu-meta"]').text()
      expect(meta).toContain('Added by Alice')
      expect(meta).toMatch(/Added .*Jul/)
      expect(meta).not.toContain('Completed')
    })

    it('[SYNC-G-406] marks the time as provisional while the item is not saved yet', async () => {
      const pool = useObjectPoolStore()
      const item = mkItem({ createdAt: '2026-07-10T09:30:00.000Z' })
      pool.set(item, { isTemp: true, scope: Scope.workspace('test') })
      const wrapper = mountRow(item)
      await wrapper.get('[data-testid="item-menu-button"]').trigger('click')

      const meta = wrapper.get('[data-testid="action-menu-meta"]').text()
      expect(meta).toContain('Added just now, not saved yet')
      expect(meta).not.toMatch(/Jul/)
    })

    it('[SYNC-G-406] marks the completion time as provisional while it is not saved yet', async () => {
      const pool = useObjectPoolStore()
      const item = mkItem({ createdAt: '2026-07-10T09:30:00.000Z' })
      pool.set(item, { scope: Scope.workspace('test') })
      pool.addPending('taskItem', item.id, {
        completedAt: '2026-07-11T14:05:00.000Z',
      })
      const wrapper = mountRow(pool.get('taskItem', item.id)!)
      await wrapper.get('[data-testid="item-menu-button"]').trigger('click')

      const meta = wrapper.get('[data-testid="action-menu-meta"]').text()
      expect(meta).toContain('Completed just now, not saved yet')
    })

    it('adds the completion moment for completed items', async () => {
      const wrapper = mountRow(
        mkItem({ completedAt: '2026-07-11T14:05:00.000Z' })
      )
      await wrapper.get('[data-testid="item-menu-button"]').trigger('click')

      const meta = wrapper.get('[data-testid="action-menu-meta"]').text()
      expect(meta).toContain('Added by Unknown')
      expect(meta).toMatch(/Completed .*Jul/)
    })
  })

  describe('due date', () => {
    it('gives the time where the viewer is, beside the workspace zone', () => {
      seedPool(
        useObjectPoolStore(),
        makeWorkspace({ timezone: 'Europe/Amsterdam' })
      )
      useWorkspaceStore().currentWorkspaceId = 'ws-1'
      useAuthStore().user = {
        id: 'user-1',
        email: 'user-1@example.com',
        name: null,
        phoneNumber: null,
        birthday: null,
        locationName: null,
        latitude: null,
        longitude: null,
        iban: null,
        ibanHolderName: null,
        timezone: 'America/New_York',
      }

      const wrapper = mountRow(mkItem({ due: '2027-01-21T20:00:00' }))

      const tooltip = wrapper
        .get('[data-testid="task-item-due-button"]')
        .attributes('title')
      expect(tooltip).toMatch(
        /^20:00 .+ \(Europe\/Amsterdam\) · 14:00 your time$/
      )
    })
  })

  it('shows a bell when the user has a reminder on the task', () => {
    useAuthStore().user = {
      id: 'user-1',
      email: 'user-1@example.com',
      name: null,
      phoneNumber: null,
      birthday: null,
      locationName: null,
      latitude: null,
      longitude: null,
      iban: null,
      ibanHolderName: null,
      timezone: null,
    }
    useObjectPoolStore().importObjects(
      [
        {
          id: 'alert-1',
          objectType: 'taskAlert',
          userId: 'user-1',
          workspaceId: 'ws-1',
          taskItemId: 'item-1',
          trigger: {
            '@type': 'OffsetTrigger',
            offset: '-PT15M',
            relativeTo: 'end',
          },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      { scope: Scope.personal() }
    )

    const wrapper = mountRow(mkItem({ due: '2027-01-21T20:00:00' }))

    expect(wrapper.find('[data-testid="task-item-alert"]').exists()).toBe(true)
  })

  it('says how a repeating task repeats', () => {
    const wrapper = mountRow(
      mkItem({
        due: '2027-01-21T20:00:00',
        recurrenceRules: [
          { '@type': 'RecurrenceRule', frequency: 'weekly', interval: 2 },
        ],
        repeatFrom: 'completion',
      })
    )

    expect(wrapper.get('[data-testid="task-item-repeat"]').text()).toBe(
      ', repeats every 2 weeks, counting from when it’s done'
    )
  })

  it('shows no repeat on a task that doesn’t repeat', () => {
    const wrapper = mountRow(mkItem({ due: '2027-01-21T20:00:00' }))

    expect(wrapper.find('[data-testid="task-item-repeat"]').exists()).toBe(
      false
    )
  })

  describe('assignee', () => {
    beforeEach(() => {
      seedPool(
        useObjectPoolStore(),
        makeMember({ id: 'm-1', userId: 'user-1', name: 'Sam' }),
        makeMember({ id: 'm-2', userId: 'user-2', name: 'Alex' })
      )
      useWorkspaceStore().currentWorkspaceId = 'ws-1'
      useAuthStore().user = {
        id: 'user-1',
        email: 'sam@example.com',
        name: 'Sam',
        phoneNumber: null,
        birthday: null,
        locationName: null,
        latitude: null,
        longitude: null,
        iban: null,
        ibanHolderName: null,
        timezone: null,
      }
    })

    it('shows no one on an unassigned task', () => {
      const wrapper = mountRow()

      expect(wrapper.find('[data-testid="task-item-assignee"]').exists()).toBe(
        false
      )
    })

    it('shows no one on a task saved by an older version, without the field', () => {
      const wrapper = mountRow(
        mkItem({ assigneeUserId: undefined as unknown as null })
      )

      expect(wrapper.find('[data-testid="task-item-assignee"]').exists()).toBe(
        false
      )
    })

    it("shows who it's assigned to, and you as You", () => {
      const theirs = mountRow(mkItem({ assigneeUserId: 'user-2' }))
      const yours = mountRow(mkItem({ assigneeUserId: 'user-1' }))

      expect(theirs.get('[data-testid="task-item-assignee"]').text()).toBe(
        'Alex'
      )
      expect(yours.get('[data-testid="task-item-assignee"]').text()).toBe('You')
    })

    it('assigns it from the menu', async () => {
      const wrapper = mount(TaskItemRow, {
        props: { item: mkItem() },
        global: { stubs: { teleport: true } },
      })
      await wrapper.get('[data-testid="item-menu-button"]').trigger('click')
      await wrapper.get('[data-testid="assign-button"]').trigger('click')

      wrapper.findComponent(TaskAssigneeDialog).vm.$emit('pick', 'user-2')
      await nextTick()

      expect(wrapper.emitted('assign')).toEqual([
        [expect.objectContaining({ id: 'item-1' }), 'user-2'],
      ])
      expect(wrapper.findComponent(TaskAssigneeDialog).exists()).toBe(false)
    })

    it('opens the same dialog from the name on the row', async () => {
      const wrapper = mount(TaskItemRow, {
        props: { item: mkItem({ assigneeUserId: 'user-2' }) },
        global: { stubs: { teleport: true } },
      })

      await wrapper.get('[data-testid="task-item-assignee"]').trigger('click')

      expect(
        wrapper.findComponent(TaskAssigneeDialog).props('assigneeUserId')
      ).toBe('user-2')
    })
  })

  describe('history rows', () => {
    it('hides the drag handle when inHistory is set', () => {
      const wrapper = mount(TaskItemRow, {
        props: { item: mkItem(), inHistory: true },
      })
      expect(
        wrapper.find('[data-testid="task-item-drag-handle"]').exists()
      ).toBe(false)
    })
  })
})
