import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskSheet from './TaskSheet.vue'
import TaskScheduleForm from './TaskScheduleForm.vue'
import TaskAssigneeChooser from './TaskAssigneeChooser.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useTaskAlertsStore } from '@/stores/taskAlerts'
import { useAuthStore } from '@/stores/auth'
import { makeTaskItem, makeTaskList, seedPool } from '@/test/factories'
import type { PoolTaskItem } from '@/types/pool'

describe('TaskSheet', () => {
  let wrapper: VueWrapper | undefined
  const taskList = makeTaskList()

  beforeEach(() => {
    setActivePinia(createPinia())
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

  afterEach(() => {
    wrapper?.unmount()
  })

  function open(
    item: Partial<PoolTaskItem> = {},
    section: 'schedule' | 'assignee' | null = null
  ) {
    seedPool(
      useObjectPoolStore(),
      taskList,
      makeTaskItem({ id: 'item-1', taskListId: taskList.id, ...item })
    )
    wrapper = mount(TaskSheet, {
      props: { itemId: 'item-1', section },
      attachTo: document.body,
    })
    return wrapper
  }

  function spyUpdate() {
    return vi.spyOn(useTaskItemsStore(), 'updateItem').mockResolvedValue()
  }

  it('shows the task’s title and note', () => {
    const sheet = open({ content: 'Milk', description: 'The oat one' })

    expect(
      (
        sheet.get('[data-testid="task-sheet-title"]')
          .element as HTMLInputElement
      ).value
    ).toBe('Milk')
    expect(
      (
        sheet.get('[data-testid="task-sheet-note"]')
          .element as HTMLTextAreaElement
      ).value
    ).toBe('The oat one')
  })

  it('saves the note when you leave it, and only if it changed', async () => {
    const updateItem = spyUpdate()
    const sheet = open({ description: 'Old' })
    const note = sheet.get('[data-testid="task-sheet-note"]')

    await note.trigger('blur')
    expect(updateItem).not.toHaveBeenCalled()

    await note.setValue('The oat one')
    await note.trigger('blur')
    expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
      description: 'The oat one',
    })
  })

  it('saves the note while you type, after a pause', async () => {
    vi.useFakeTimers()
    try {
      const updateItem = spyUpdate()
      const note = open().get('[data-testid="task-sheet-note"]')

      await note.setValue('Oat')
      expect(updateItem).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)

      expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
        description: 'Oat',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves a note once, though the field loses focus before it lands', async () => {
    vi.useFakeTimers()
    try {
      const updateItem = spyUpdate()
      const note = open().get('[data-testid="task-sheet-note"]')

      await note.setValue('Oat')
      await vi.advanceTimersByTimeAsync(1000)
      await note.trigger('blur')

      expect(updateItem).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('renames the task, and keeps the old title when the new one is empty', async () => {
    const updateItem = spyUpdate()
    const title = open({ content: 'Bread' }).get(
      '[data-testid="task-sheet-title"]'
    )

    await title.setValue('  ')
    await title.trigger('keydown.enter')
    expect(updateItem).not.toHaveBeenCalled()
    expect((title.element as HTMLInputElement).value).toBe('Bread')

    await title.setValue('Sourdough')
    await title.trigger('keydown.enter')
    expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
      content: 'Sourdough',
    })
  })

  it('saves a new title once, though the field loses focus before it lands', async () => {
    const updateItem = spyUpdate()
    const title = open({ content: 'Bread' }).get(
      '[data-testid="task-sheet-title"]'
    )

    await title.setValue('Sourdough')
    await title.trigger('keydown.enter')
    await title.trigger('blur')

    expect(updateItem).toHaveBeenCalledTimes(1)
  })

  it('ticks the task off', async () => {
    const updateItem = spyUpdate()
    const sheet = open()

    await sheet.get('[data-testid="task-sheet-done"]').setValue(true)

    expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
      completed: true,
    })
  })

  it('closes with its Close button and with Escape', async () => {
    const sheet = open()

    const close = sheet.findAll('button').find((b) => b.text() === 'Close')!
    await close.trigger('click')
    await sheet.trigger('keydown', { key: 'Escape' })

    expect(sheet.emitted('close')).toHaveLength(2)
  })

  it('closes, and says so, when the task is deleted from under it', async () => {
    const sheet = open()

    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(sheet.emitted('close')).toHaveLength(1)
  })

  describe('schedule', () => {
    it('opens the schedule straight away when asked', () => {
      expect(
        open({}, 'schedule').findComponent(TaskScheduleForm).exists()
      ).toBe(true)
      wrapper!.unmount()
      expect(open().findComponent(TaskScheduleForm).exists()).toBe(false)
    })

    it('leaves the due date alone when only the reminder changed', async () => {
      const updateItem = spyUpdate()
      const setAlert = vi
        .spyOn(useTaskAlertsStore(), 'setAlert')
        .mockResolvedValue(undefined)
      const sheet = open(
        { due: '2099-05-04T09:30:00', showWithoutTime: false },
        'schedule'
      )

      sheet.findComponent(TaskScheduleForm).vm.$emit('save', {
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
        alertOffset: '-PT15M',
        recurrenceRules: null,
        repeatFrom: 'due',
      })
      await flushPromises()

      expect(updateItem).not.toHaveBeenCalled()
      expect(setAlert).toHaveBeenCalledWith(
        taskList.workspaceId,
        taskList.id,
        'item-1',
        '-PT15M'
      )
    })

    it('sends a repeat chosen with the due date, and only what changed', async () => {
      const updateItem = spyUpdate()
      vi.spyOn(useTaskAlertsStore(), 'setAlert').mockResolvedValue(undefined)
      const sheet = open(
        { due: '2099-05-04T09:30:00', showWithoutTime: false },
        'schedule'
      )

      const daily = [{ '@type': 'RecurrenceRule', frequency: 'daily' }] as const
      sheet.findComponent(TaskScheduleForm).vm.$emit('save', {
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
        alertOffset: null,
        recurrenceRules: daily,
        repeatFrom: 'completion',
      })
      await flushPromises()

      expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
        recurrenceRules: daily,
        repeatFrom: 'completion',
      })
    })

    it('leaves a saved repeat alone when only the reminder changed', async () => {
      const updateItem = spyUpdate()
      vi.spyOn(useTaskAlertsStore(), 'setAlert').mockResolvedValue(undefined)
      const stored = JSON.parse(
        '[{"@type": "RecurrenceRule", "byDay": [{"day": "tu", "@type": "NDay"}], "frequency": "weekly"}]'
      )
      const sheet = open(
        {
          due: '2099-05-05T09:30:00',
          recurrenceRules: stored,
          repeatFrom: 'due',
        },
        'schedule'
      )

      sheet.findComponent(TaskScheduleForm).vm.$emit('save', {
        due: '2099-05-05T09:30:00',
        showWithoutTime: false,
        alertOffset: '-PT15M',
        recurrenceRules: [
          {
            '@type': 'RecurrenceRule',
            frequency: 'weekly',
            byDay: [{ '@type': 'NDay', day: 'tu' }],
          },
        ],
        repeatFrom: 'due',
      })
      await flushPromises()

      expect(updateItem).not.toHaveBeenCalled()
    })

    it('folds the schedule away again once saved', async () => {
      spyUpdate()
      vi.spyOn(useTaskAlertsStore(), 'setAlert').mockResolvedValue(undefined)
      const sheet = open({}, 'schedule')

      sheet.findComponent(TaskScheduleForm).vm.$emit('save', {
        due: '2099-05-04T00:00:00',
        showWithoutTime: true,
        alertOffset: null,
        recurrenceRules: null,
        repeatFrom: 'due',
      })
      await flushPromises()

      expect(sheet.findComponent(TaskScheduleForm).exists()).toBe(false)
    })
  })

  describe('assignee', () => {
    it('assigns the person picked', async () => {
      const updateItem = spyUpdate()
      const sheet = open({}, 'assignee')

      sheet.findComponent(TaskAssigneeChooser).vm.$emit('pick', 'user-2')
      await flushPromises()

      expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
        assigneeUserId: 'user-2',
      })
      expect(sheet.findComponent(TaskAssigneeChooser).exists()).toBe(false)
    })

    it('sends nothing when the task already has that person', async () => {
      const updateItem = spyUpdate()
      const sheet = open({ assigneeUserId: 'user-2' }, 'assignee')

      sheet.findComponent(TaskAssigneeChooser).vm.$emit('pick', 'user-2')
      await flushPromises()

      expect(updateItem).not.toHaveBeenCalled()
    })
  })
})
