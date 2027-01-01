import { Scope } from '@/api/scope'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskItemRow from './TaskItemRow.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import {
  makeMember,
  makeTaskList,
  makeWorkspace,
  seedPool,
} from '@/test/factories'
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
    description: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

// The signed-in user has a reminder on item-1
function seedReminder(): void {
  useAuthStore().account = {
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

  describe('highlight', () => {
    it('asks for the highlight under the pointer, and lets it go after', async () => {
      const wrapper = mountRow()
      const row = wrapper.get('[data-testid="task-item-row"]')

      await row.trigger('mouseenter')
      await row.trigger('mouseleave')

      expect(wrapper.emitted('highlight')).toHaveLength(1)
      expect(wrapper.emitted('unhighlight')).toEqual([
        [expect.objectContaining({ id: 'item-1' })],
      ])
    })
  })

  describe('opening the task', () => {
    it('shows the content as a button that opens the task sheet', async () => {
      const wrapper = mountRow()

      expect(wrapper.find('input[type="text"]').exists()).toBe(false)
      await wrapper.get('[data-testid="task-item-content"]').trigger('click')

      expect(wrapper.emitted('open')).toEqual([
        [expect.objectContaining({ id: 'item-1' })],
      ])
    })

    it('opens it from anywhere on its text and details, one target read as one', async () => {
      const wrapper = mountRow(
        mkItem({ due: '2027-01-21T20:00:00', description: 'Oat' })
      )

      await wrapper.get('[data-testid="task-item-due"]').trigger('click')
      await wrapper.get('[data-testid="task-item-note"]').trigger('click')

      expect(wrapper.emitted('open')).toHaveLength(2)
      const target = wrapper.get('[data-testid="task-item-open"]')
      expect(target.text()).toContain('Buy milk')
      expect(target.text()).toContain('has a note')
    })

    it('marks the task whose sheet is open', () => {
      const open = mount(TaskItemRow, { props: { item: mkItem(), open: true } })
      const closed = mountRow()

      expect(
        open.get('[data-testid="task-item-open"]').attributes('aria-current')
      ).toBe('true')
      expect(
        closed.get('[data-testid="task-item-open"]').attributes('aria-current')
      ).toBeUndefined()
    })

    describe('for a done task in the history', () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-12-21T12:00:00Z'))
      })

      afterEach(() => {
        vi.useRealTimers()
      })

      it('shows when it was done, not when it was due', () => {
        const wrapper = mount(TaskItemRow, {
          props: {
            item: mkItem({
              due: '2027-01-21T20:00:00',
              completedAt: '2026-12-20T10:00:00Z',
            }),
            inHistory: true,
          },
        })

        expect(wrapper.find('[data-testid="task-item-due"]').exists()).toBe(
          false
        )
        expect(wrapper.get('[data-testid="task-item-done"]').text()).toBe(
          'Done Dec 20'
        )
      })

      it('gives the year when that was another one', () => {
        const wrapper = mount(TaskItemRow, {
          props: {
            item: mkItem({ completedAt: '2025-12-20T10:00:00Z' }),
            inHistory: true,
          },
        })

        expect(wrapper.get('[data-testid="task-item-done"]').text()).toBe(
          'Done Dec 20, 2025'
        )
      })
    })

    it('says the task has a note, and only when it has one', () => {
      expect(
        mountRow(mkItem({ description: 'Oat' }))
          .get('[data-testid="task-item-note"]')
          .text()
      ).toBe(', has a note')
      expect(
        mountRow(mkItem({ description: null }))
          .find('[data-testid="task-item-note"]')
          .exists()
      ).toBe(false)
    })
  })

  it('has no menu: the task sheet holds what one would', () => {
    const wrapper = mountRow(mkItem())

    expect(wrapper.find('[data-testid="item-menu-button"]').exists()).toBe(
      false
    )
  })

  describe('due date', () => {
    it('gives the time where the viewer is, beside the zone of its own workspace', () => {
      seedPool(
        useObjectPoolStore(),
        makeWorkspace({ timezone: 'Europe/Amsterdam' }),
        makeTaskList({ workspaceId: 'ws-1' }),
        makeWorkspace({ id: 'ws-current', timezone: 'Asia/Tokyo' })
      )
      useWorkspaceStore().currentWorkspaceId = 'ws-current'
      useAuthStore().account = {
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
        .get('[data-testid="task-item-due"]')
        .element.parentElement!.getAttribute('title')
      expect(tooltip).toMatch(
        /^8:00 PM .+ \(Europe\/Amsterdam\) · 2:00 PM your time$/
      )
    })
  })

  it('shows a bell when the user has a reminder on the task', () => {
    seedReminder()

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
      useAuthStore().account = {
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

  describe('in Planned', () => {
    function mountPlanned(
      item: PoolTaskItem,
      planned: { dueText: string | null; listName: string }
    ) {
      return mount(TaskItemRow, { props: { item, planned } })
    }

    it('names its list, says only what its group doesn’t, and can’t be dragged', () => {
      const wrapper = mountPlanned(
        mkItem({ due: '2027-01-13T09:30:00', showWithoutTime: false }),
        { dueText: '09:30', listName: 'Shop' }
      )

      expect(wrapper.get('[data-testid="task-item-list"]').text()).toBe('Shop')
      expect(wrapper.get('[data-testid="task-item-due"]').text()).toBe('09:30')
      expect(
        wrapper.find('[data-testid="task-item-drag-handle"]').exists()
      ).toBe(false)
    })

    it('leaves the date out when its group says it all', () => {
      const wrapper = mountPlanned(
        mkItem({ due: '2027-01-13T00:00:00', showWithoutTime: true }),
        { dueText: null, listName: 'Shop' }
      )

      expect(wrapper.find('[data-testid="task-item-due"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="task-item-list"]').text()).toBe('Shop')
      // Nor an empty place for it, which would double the gap after the list
      expect(wrapper.findAll('[title]')).toHaveLength(0)
    })

    it('still shows its reminder when the date is left out', () => {
      seedReminder()

      const wrapper = mountPlanned(
        mkItem({ due: '2027-01-13T00:00:00', showWithoutTime: true }),
        { dueText: null, listName: 'Shop' }
      )

      expect(wrapper.find('[data-testid="task-item-alert"]').exists()).toBe(
        true
      )
    })
  })
})
