import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskSheet from './TaskSheet.vue'
import TaskAssigneeChooser from './TaskAssigneeChooser.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useTaskAlertsStore } from '@/stores/taskAlerts'
import { useAuthStore } from '@/stores/auth'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useNotificationsStore } from '@/stores/notifications'
import { useWorkspaceStore } from '@/stores/workspace'
import { useWebSocketStore } from '@/stores/websocket'
import {
  ChangeNotStoredError,
  CommandQueuedError,
  useCommandQueueStore,
} from '@/stores/commandQueue'
import type { Rejection } from '@/api/commandDb'
import { ref } from 'vue'
import {
  makeMember,
  makeTaskItem,
  makeTaskList,
  makeWorkspace,
  seedPool,
} from '@/test/factories'
import { showingChange } from '@/test/fakeQueue'
import type { PoolTaskAlert, PoolTaskItem } from '@/types/pool'

describe('TaskSheet', () => {
  let wrapper: VueWrapper | undefined
  const taskList = makeTaskList()

  beforeEach(() => {
    setActivePinia(createPinia())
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

  afterEach(() => {
    wrapper?.unmount()
  })

  function open(
    item: Partial<PoolTaskItem> = {},
    section: 'sheet' | null = null
  ) {
    seedPool(
      useObjectPoolStore(),
      makeWorkspace({ id: taskList.workspaceId }),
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

  function stubReminder(offset: string) {
    vi.spyOn(useTaskAlertsStore(), 'alertFor').mockReturnValue({
      trigger: { offset },
    } as ReturnType<ReturnType<typeof useTaskAlertsStore>['alertFor']>)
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
    expect(updateItem).toHaveBeenCalledWith(
      taskList.id,
      'item-1',
      {
        description: 'The oat one',
      },
      expect.anything()
    )
  })

  describe('[SYNC-G-105] when the device cannot store a change', () => {
    const notStored = () => new ChangeNotStoredError(new Error('Disk full'))

    it.each([
      ['title', { content: 'Bread' }, { content: 'Milk' }],
      ['note', { description: 'Bread' }, { description: 'Milk' }],
    ])(
      'keeps the %s as not saved, so leaving the field saves it again',
      async (field, changes, before) => {
        const updateItem = spyUpdate().mockRejectedValueOnce(notStored())
        const sheet = open(before)
        const input = sheet.get(`[data-testid="task-sheet-${field}"]`)
        await input.setValue('Bread')
        await input.trigger('blur')
        await flushPromises()
        expect((input.element as HTMLTextAreaElement).value).toBe('Bread')
        expect(sheet.text()).toContain('Couldn’t save')

        updateItem.mockClear()
        await input.trigger('blur')
        await flushPromises()

        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          changes,
          expect.objectContaining(before)
        )
        expect(sheet.text()).not.toContain('Couldn’t save')
      }
    )

    it('shows the schedule the task has', async () => {
      vi.useFakeTimers()
      try {
        spyUpdate().mockRejectedValueOnce(notStored())
        const sheet = open({
          due: '2099-05-04T00:00:00',
          showWithoutTime: true,
        })
        const date = sheet.get<HTMLInputElement>('input[type="date"]')
        await date.setValue('2099-05-05')
        await vi.advanceTimersByTimeAsync(1000)

        expect(date.element.value).toBe('2099-05-04')
        expect(sheet.text()).not.toContain('Saved')
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows the reminder the task has', async () => {
      vi.useFakeTimers()
      try {
        spyUpdate()
        vi.spyOn(useTaskAlertsStore(), 'setAlert').mockRejectedValueOnce(
          notStored()
        )
        const sheet = open({
          due: '2099-05-04T00:00:00',
          showWithoutTime: true,
        })
        const reminder = sheet.findAll('select')[0]!
        await reminder.setValue(
          reminder.findAll('option')[1]!.attributes('value')
        )
        await vi.advanceTimersByTimeAsync(1000)

        expect((reminder.element as HTMLSelectElement).value).toBe('')
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps what was typed since, when several saves in a row fail', async () => {
      const updateItem = spyUpdate()
        .mockRejectedValueOnce(notStored())
        .mockRejectedValueOnce(notStored())
      const sheet = open({ description: 'A' })
      const note = sheet.get('[data-testid="task-sheet-note"]')
      await note.setValue('AB')
      void note.trigger('blur')
      await note.setValue('ABC')
      await note.trigger('blur')
      await flushPromises()

      updateItem.mockClear()
      await note.setValue('AB')
      await note.trigger('blur')

      expect(updateItem).toHaveBeenCalledWith(
        taskList.id,
        'item-1',
        { description: 'AB' },
        expect.objectContaining({ description: 'A' })
      )
    })

    // Fails once the test says so, so something can happen meanwhile
    function failLater(updateItem: ReturnType<typeof spyUpdate>) {
      let fail!: () => void
      updateItem.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = () => reject(notStored())
          })
      )
      return () => fail()
    }

    it.each([
      ['title', { content: 'Milk' }, { content: 'Oat milk' }],
      ['note', { description: 'Milk' }, { description: 'Oat milk' }],
    ])(
      'saves the %s again as a change to what you saw, not to what a partner made of it since',
      async (field, before, partners) => {
        const updateItem = spyUpdate()
        const fail = failLater(updateItem)
        const sheet = open(before)
        const input = sheet.get(`[data-testid="task-sheet-${field}"]`)
        await input.setValue('Bread')
        await input.trigger('blur')
        renameElsewhere(partners)
        fail()
        await flushPromises()

        updateItem.mockClear()
        await input.trigger('blur')

        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          expect.anything(),
          expect.objectContaining(before)
        )
      }
    )

    it('goes on saying the title is not saved after another change is', async () => {
      spyUpdate().mockRejectedValueOnce(notStored())
      const sheet = open({ content: 'Milk', description: '' })
      const title = sheet.get('[data-testid="task-sheet-title"]')
      await title.setValue('Bread')
      await title.trigger('blur')
      await flushPromises()

      const note = sheet.get('[data-testid="task-sheet-note"]')
      await note.setValue('Oat')
      await note.trigger('blur')
      await flushPromises()

      expect(sheet.text()).toContain('Couldn’t save')
    })

    it('has nothing left to save once the title is put back', async () => {
      spyUpdate().mockRejectedValueOnce(notStored())
      const sheet = open({ content: 'Milk' })
      const title = sheet.get('[data-testid="task-sheet-title"]')
      await title.setValue('Bread')
      await title.trigger('blur')
      await flushPromises()

      await title.setValue('Milk')
      await title.trigger('blur')

      expect(sheet.text()).not.toContain('Couldn’t save')
    })

    it('saves a date again that could not be stored while the next was typed', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const fail = failLater(updateItem)
        const sheet = open({
          due: '2099-05-04T00:00:00',
          showWithoutTime: true,
        })
        const date = sheet.get('input[type="date"]')
        await date.setValue('2099-05-05')
        await vi.advanceTimersByTimeAsync(1000)
        await date.setValue('2099-05-06')
        await date.setValue('2099-05-05')
        fail()
        await vi.advanceTimersByTimeAsync(0)

        updateItem.mockClear()
        await vi.advanceTimersByTimeAsync(1000)

        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          expect.objectContaining({ due: '2099-05-05T00:00:00' }),
          expect.objectContaining({ due: '2099-05-04T00:00:00' })
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows the date again when it could not be cleared', async () => {
      spyUpdate().mockRejectedValueOnce(notStored())
      const sheet = open({ due: '2099-05-04T00:00:00', showWithoutTime: true })

      await sheet
        .findAll('button')
        .find((button) => button.text() === 'Clear date')!
        .trigger('click')
      await flushPromises()

      expect(
        sheet.get<HTMLInputElement>('input[type="date"]').element.value
      ).toBe('2099-05-04')
      expect(useNotificationsStore().notifications).toEqual([])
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

      expect(updateItem).toHaveBeenCalledWith(
        taskList.id,
        'item-1',
        {
          description: 'Oat',
        },
        expect.anything()
      )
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
    expect(updateItem).toHaveBeenCalledWith(
      taskList.id,
      'item-1',
      {
        content: 'Sourdough',
      },
      expect.anything()
    )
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

  function renameElsewhere(changes: Partial<PoolTaskItem>) {
    const pool = useObjectPoolStore()
    pool.set({
      ...pool.get('taskItem', 'item-1')!,
      ...changes,
      updatedAt: '2100-01-01T00:00:00Z',
    })
  }

  it('keeps a partner’s new title when you only visited the field', async () => {
    const updateItem = spyUpdate()
    const sheet = open({ content: 'Milk' })
    const title = sheet.get<HTMLInputElement>(
      '[data-testid="task-sheet-title"]'
    )

    title.element.focus()
    renameElsewhere({ content: 'Oat milk' })
    await flushPromises()
    await title.trigger('blur')

    expect(updateItem).not.toHaveBeenCalled()
    expect(title.element.value).toBe('Oat milk')
  })

  it('keeps a partner’s new note when you only visited the field', async () => {
    const updateItem = spyUpdate()
    const sheet = open({ description: 'Old' })
    const note = sheet.get<HTMLTextAreaElement>(
      '[data-testid="task-sheet-note"]'
    )

    await note.trigger('focus')
    renameElsewhere({ description: 'The oat one' })
    await flushPromises()
    await note.trigger('blur')

    expect(updateItem).not.toHaveBeenCalled()
    expect(note.element.value).toBe('The oat one')
  })

  it('keeps a new title when the sheet closes before you leave the field', async () => {
    const updateItem = spyUpdate()
    const sheet = open({ content: 'Bread' })

    await sheet.get('[data-testid="task-sheet-title"]').setValue('Sourdough')
    sheet.unmount()
    wrapper = undefined

    expect(updateItem).toHaveBeenCalledWith(
      taskList.id,
      'item-1',
      {
        content: 'Sourdough',
      },
      expect.anything()
    )
  })

  it('links what a note links to, without the full stop after it', () => {
    const sheet = open({
      description:
        'See https://shop.example/oat). And https://shop.example/oat.',
    })

    const links = sheet.findAll('a').map((a) => a.attributes('href'))
    expect(links).toEqual(['https://shop.example/oat'])
  })

  it('asks for its task to be deleted, and claims no delete by anyone else', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    const sheet = open()

    const deleteButton = sheet
      .findAll('button')
      .find((button) => button.text() === 'Delete task')!
    await deleteButton.trigger('click')
    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(sheet.emitted('delete')).toEqual([
      [expect.objectContaining({ id: 'item-1' })],
    ])
    expect(showInfo).not.toHaveBeenCalled()
  })

  it('takes you to the task in its list from the list name', async () => {
    const sheet = open()

    await sheet
      .get(`button[aria-label="Show in ${taskList.name}"]`)
      .trigger('click')

    expect(sheet.emitted('showInList')).toHaveLength(1)
  })

  it('keeps what tells two links apart, and writes addresses as people do', () => {
    const sheet = open({
      description: [
        'https://www.youtube.com/watch?v=abc',
        'https://www.youtube.com/watch?v=xyz',
        'https://de.wikipedia.org/wiki/Stra%C3%9Fe',
        'https://bücher.de/x',
      ].join(' '),
    })

    expect(sheet.findAll('a').map((a) => a.text())).toEqual([
      'youtube.com/watch?v=abc',
      'youtube.com/watch?v=xyz',
      'de.wikipedia.org/wiki/Straße',
      'bücher.de/x',
    ])
  })

  it('offers no way to its list before the list has arrived', async () => {
    const sheet = open()

    useObjectPoolStore().remove('taskList', taskList.id)
    await flushPromises()

    expect(sheet.find('button[aria-label^="Show in"]').exists()).toBe(false)
  })

  it('names a link by where it goes, not the whole address again', () => {
    const sheet = open({
      description:
        'Number is on https://www.example.com/plumbers/noord?ref=fridge and https://maps.example.org/',
    })

    const links = sheet.findAll('a')
    expect(links.map((a) => a.text())).toEqual([
      'example.com/plumbers/noord',
      'maps.example.org',
    ])
    expect(links[0]!.attributes('href')).toBe(
      'https://www.example.com/plumbers/noord?ref=fridge'
    )
    expect(links[0]!.attributes('title')).toBe(
      'https://www.example.com/plumbers/noord?ref=fridge'
    )
  })

  it('shows a long title whole, on as many lines as it takes', () => {
    const sheet = open({
      content: 'Book the ferry to Texel for the long weekend',
    })

    expect(sheet.get('[data-testid="task-sheet-title"]').element.tagName).toBe(
      'TEXTAREA'
    )
  })

  it('says who has it right under the title, before the note and schedule', () => {
    const text = open({ due: '2099-05-04T09:30:00' }).text()

    expect(text.indexOf('Assigned to')).toBeLessThan(text.indexOf('Note'))
    expect(text.indexOf('Note')).toBeLessThan(text.indexOf('Schedule'))
  })

  it('offers to clear the date right by it, before the reminder', () => {
    const text = open({ due: '2099-05-04T09:30:00' }).text()

    expect(text.indexOf('Clear date')).toBeLessThan(text.indexOf('Remind me'))
  })

  it('says which keys step through the tasks', () => {
    expect(open().text()).toContain('j / k next or previous task')
  })

  it('keeps Tab inside the sheet where it fills the screen', async () => {
    const sheet = open()
    await flushPromises()
    const buttons = sheet.findAll('button')
    const last = buttons[buttons.length - 1]!.element as HTMLButtonElement
    last.focus()

    last.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
    )

    expect(sheet.element.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(last)
  })

  it('asks for the task to be ticked off, as its row would', async () => {
    const updateItem = spyUpdate()
    const sheet = open()

    await sheet.get('[data-testid="task-sheet-done"]').setValue(true)

    expect(sheet.emitted('toggle')).toEqual([
      [expect.objectContaining({ id: 'item-1' })],
    ])
    expect(updateItem).not.toHaveBeenCalled()
  })

  it('closes with its Close button and with Escape', async () => {
    const sheet = open()

    const close = sheet.findAll('button').find((b) => b.text() === 'Close')!
    await close.trigger('click')
    await sheet.trigger('keydown', { key: 'Escape' })

    expect(sheet.emitted('close')).toHaveLength(2)
  })

  it('can’t be assigned while its list isn’t known', async () => {
    const sheet = open()

    useObjectPoolStore().remove('taskList', taskList.id)
    await flushPromises()

    const toggle = sheet.get('[data-testid="task-sheet-assignee"]')
    expect(toggle.attributes('disabled')).toBeDefined()
  })

  describe('of a workspace that isn’t the current one', () => {
    beforeEach(() => {
      seedPool(
        useObjectPoolStore(),
        makeWorkspace({ id: 'ws-tokyo', timezone: 'Asia/Tokyo' }),
        makeMember({ id: 'm-here', userId: 'user-2', name: 'Alex' }),
        makeMember({
          id: 'm-there',
          workspaceId: 'ws-tokyo',
          userId: 'user-3',
          name: 'Kim',
        })
      )
      useWorkspaceStore().currentWorkspaceId = 'ws-tokyo'
    })

    it('offers the members of its own', async () => {
      const sheet = open()

      await sheet.get('[data-testid="task-sheet-assignee"]').trigger('click')

      const names = sheet
        .findAll('[data-testid="assignee-name"]')
        .map((name) => name.text())
      expect(names).toEqual(['Nobody', 'Alex'])
    })

    it('reads its time in the zone of its own', async () => {
      vi.useFakeTimers({ now: new Date('2027-01-21T12:00:00Z') })
      try {
        stubReminder('-PT15M')
        // Still to come in Amsterdam, hours ago in Tokyo
        const sheet = open({ due: '2027-01-21T13:30:00' })

        expect(sheet.get('[data-testid="remind-hint"]').text()).not.toContain(
          'already past'
        )
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('closes, and says so, when the task is deleted from under it', async () => {
    const sheet = open()

    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(sheet.emitted('close')).toHaveLength(1)
  })

  it('claims no delete when the task went with its workspace, which you lost', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    const sheet = open()

    useWorkspaceStore().markLost(taskList.workspaceId)
    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(showInfo).not.toHaveBeenCalled()
    expect(sheet.emitted('close')).toHaveLength(1)
  })

  it('claims no delete when the task went with a workspace the server doesn’t have yet', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    const sheet = open()

    vi.spyOn(useObjectPoolStore(), 'isTemp').mockImplementation(
      (id) => id === taskList.workspaceId
    )
    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(showInfo).not.toHaveBeenCalled()
    expect(sheet.emitted('close')).toHaveLength(1)
  })

  it('names who deleted it, when that was someone else', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    seedPool(
      useObjectPoolStore(),
      makeMember({ userId: 'user-2', name: 'Alex' })
    )
    open()

    useWebSocketStore().changedBy = { 'item-1': { userId: 'user-2', at: 1 } }
    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(showInfo).toHaveBeenCalledWith('Alex deleted this task.')
  })

  it('adds nothing to the toast of a delete made on this device', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    const sheet = open()

    useCommandQueueStore().pendingList = [
      {
        id: 'cmd-1',
        label: null,
        method: 'DELETE',
        path: `/task-lists/${taskList.id}/items/item-1`,
        state: 'queued',
        attempts: 0,
        stuck: false,
        held: true,
        contested: false,
      },
    ] as ReturnType<typeof useCommandQueueStore>['pendingList']
    useObjectPoolStore().remove('taskItem', 'item-1')
    await flushPromises()

    expect(sheet.emitted('close')).toHaveLength(1)
    expect(showInfo).not.toHaveBeenCalled()
  })

  describe('schedule', () => {
    async function afterAPause() {
      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
    }

    function dateField(sheet: VueWrapper) {
      return sheet.get<HTMLInputElement>('input[type="date"]')
    }

    it('shows the schedule without opening anything', () => {
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      expect(dateField(sheet).element.value).toBe('2099-05-04')
      expect(sheet.find('input[type="time"]').exists()).toBe(true)
      expect(sheet.find('select').exists()).toBe(true)
      expect(sheet.text()).not.toContain('Save')
    })

    it('asks only for a date until there is one', () => {
      const sheet = open({ due: null })

      expect(sheet.find('input[type="date"]').exists()).toBe(true)
      expect(sheet.find('input[type="time"]').exists()).toBe(false)
      expect(sheet.find('select').exists()).toBe(false)
    })

    it('saves a changed date after a pause', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const setAlert = vi
          .spyOn(useTaskAlertsStore(), 'setAlert')
          .mockResolvedValue(undefined)
        const sheet = open({ due: null })

        await dateField(sheet).setValue('2099-05-04')
        expect(updateItem).not.toHaveBeenCalled()
        await afterAPause()

        expect(updateItem).toHaveBeenCalledTimes(1)
        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          {
            due: '2099-05-04T00:00:00',
            showWithoutTime: true,
          },
          expect.anything()
        )
        expect(setAlert).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('sets no reminder when the server refused the date it goes with', async () => {
      spyUpdate().mockRejectedValueOnce(new Error('Refused'))
      const setAlert = vi
        .spyOn(useTaskAlertsStore(), 'setAlert')
        .mockResolvedValue(undefined)
      const sheet = open({ due: '2099-05-04T00:00:00', showWithoutTime: true })

      const reminder = sheet.findAll('select')[0]!
      await dateField(sheet).setValue('2099-05-05')
      await reminder.setValue(
        reminder.findAll('option')[1]!.attributes('value')
      )
      sheet.unmount()
      await flushPromises()

      expect(setAlert).not.toHaveBeenCalled()
    })

    it('waits for a whole year before saving a date', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const sheet = open({ due: null })

        await dateField(sheet).setValue('0002-05-04')
        await afterAPause()

        expect(updateItem).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('clears the date, and its reminder with it', async () => {
      const updateItem = spyUpdate()
      const setAlert = vi
        .spyOn(useTaskAlertsStore(), 'setAlert')
        .mockResolvedValue(undefined)
      stubReminder('-PT15M')
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      const clear = sheet
        .findAll('button')
        .find((button) => button.text() === 'Clear date')!
      await clear.trigger('click')
      await flushPromises()

      expect(updateItem).toHaveBeenCalledWith(
        taskList.id,
        'item-1',
        {
          due: null,
          showWithoutTime: false,
        },
        expect.anything()
      )
      expect(setAlert).toHaveBeenCalledWith(
        taskList.workspaceId,
        taskList.id,
        'item-1',
        null
      )
    })

    it('leaves the cursor in the date once it is cleared', async () => {
      spyUpdate()
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      const clear = sheet
        .findAll('button')
        .find((button) => button.text() === 'Clear date')!
      ;(clear.element as HTMLButtonElement).focus()
      await clear.trigger('click')
      await flushPromises()

      expect(document.activeElement).toBe(dateField(sheet).element)
    })

    it('says the reminder is yours alone', () => {
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      expect(sheet.text()).toContain('Only you get this reminder')
    })

    const timeHint = 'without one, it’s any time that day'

    it('explains the time while there is none', () => {
      const sheet = open({ due: '2099-05-04T00:00:00', showWithoutTime: true })

      expect(sheet.text()).toContain(timeHint)
    })

    it('leaves the explanation out once there is a time', () => {
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      expect(sheet.text()).not.toContain(timeHint)
    })

    it('offers no reminder or repeat on a done task, and says why', () => {
      const sheet = open({
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
        completedAt: '2099-05-04T10:00:00Z',
      })

      const selects = sheet.findAll('select')
      expect(
        selects.every((select) => select.attributes('disabled') !== undefined)
      ).toBe(true)
      expect(sheet.text()).toContain('A done task doesn’t remind or repeat')
    })

    it('offers to undo clearing the date', async () => {
      const updateItem = spyUpdate()
      const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
      const rule = [{ '@type': 'RecurrenceRule', frequency: 'daily' }] as const
      const sheet = open({
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
        recurrenceRules: [...rule],
        repeatFrom: 'completion',
      })

      await sheet
        .findAll('button')
        .find((button) => button.text() === 'Clear date')!
        .trigger('click')
      await flushPromises()
      expect(showInfo).toHaveBeenCalledWith(
        'Date cleared',
        expect.objectContaining({ actionLabel: 'Undo', duration: 10_000 })
      )

      updateItem.mockClear()
      showInfo.mock.calls[0]![1]!.action!()
      await flushPromises()
      expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
        recurrenceRules: [...rule],
        repeatFrom: 'completion',
      })
    })

    it('shows a date changed elsewhere', async () => {
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      const pool = useObjectPoolStore()
      pool.set({
        ...pool.get('taskItem', 'item-1')!,
        due: '2099-06-01T09:30:00',
        updatedAt: '2100-01-01T00:00:00Z',
      })
      await flushPromises()

      expect(dateField(sheet).element.value).toBe('2099-06-01')
    })

    it('shows a time changed elsewhere while the cursor is in the form, and keeps it', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const setAlert = vi
          .spyOn(useTaskAlertsStore(), 'setAlert')
          .mockResolvedValue(undefined)
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
        })
        await flushPromises()

        const pool = useObjectPoolStore()
        pool.set({
          ...pool.get('taskItem', 'item-1')!,
          due: '2099-05-04T18:00:00',
          updatedAt: '2100-01-01T00:00:00Z',
        })
        await flushPromises()
        expect(
          sheet.get<HTMLInputElement>('input[type="time"]').element.value
        ).toBe('18:00')

        await sheet.get('select').setValue('-PT15M')
        await afterAPause()
        expect(updateItem).not.toHaveBeenCalled()
        expect(setAlert).toHaveBeenCalledWith(
          taskList.workspaceId,
          taskList.id,
          'item-1',
          '-PT15M'
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('saves nothing when the task changes elsewhere', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const setAlert = vi
          .spyOn(useTaskAlertsStore(), 'setAlert')
          .mockResolvedValue(undefined)
        const pool = useObjectPoolStore()
        const alert: PoolTaskAlert = {
          id: 'alert-1',
          objectType: 'taskAlert',
          userId: 'user-1',
          workspaceId: taskList.workspaceId,
          taskItemId: 'item-1',
          trigger: {
            '@type': 'OffsetTrigger',
            offset: '-PT15M',
            relativeTo: 'end',
          },
          createdAt: '2099-01-01T00:00:00Z',
          updatedAt: '2099-01-01T00:00:00Z',
        }
        pool.set(alert)
        open({ due: '2099-05-04T09:30:00', showWithoutTime: false })
        await flushPromises()

        // Ticked done: the reminder moves on to the next one
        pool.set({
          ...pool.get('taskItem', 'item-1')!,
          completedAt: '2099-05-04T10:00:00Z',
          updatedAt: '2100-01-01T00:00:00Z',
        })
        await flushPromises()
        pool.remove('taskAlert', 'alert-1')
        await afterAPause()

        expect(updateItem).not.toHaveBeenCalled()
        expect(setAlert).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('clears the date when the field is emptied', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        vi.spyOn(useTaskAlertsStore(), 'setAlert').mockResolvedValue(undefined)
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
        })

        await dateField(sheet).setValue('')
        await afterAPause()

        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          {
            due: null,
            showWithoutTime: false,
          },
          expect.anything()
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('waits for a whole time before saving one', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
        })

        // Halfway through retyping, a time input reports no value
        const timeInput = sheet.get<HTMLInputElement>('input[type="time"]')
        Object.defineProperty(timeInput.element, 'validity', {
          value: { badInput: true },
        })
        await timeInput.setValue('')
        await afterAPause()

        expect(updateItem).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('says so when the sheet closes on a half-typed time', async () => {
      const updateItem = spyUpdate()
      const showError = vi.spyOn(useNotificationsStore(), 'showError')
      const sheet = open({ due: '2099-05-04T09:30:00', showWithoutTime: false })

      const timeInput = sheet.get<HTMLInputElement>('input[type="time"]')
      Object.defineProperty(timeInput.element, 'validity', {
        value: { badInput: true },
      })
      await timeInput.setValue('')
      sheet.unmount()

      expect(updateItem).not.toHaveBeenCalled()
      expect(showError).toHaveBeenCalledWith(
        expect.stringContaining('date wasn’t saved')
      )
    })

    it('waits for a whole time in a time field that came back with a new date', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
        })
        // Looked at once, so the field it finds is the first one
        await sheet.get('input[type="time"]').setValue('09:45')
        await afterAPause()
        await dateField(sheet).setValue('')
        await afterAPause()
        await dateField(sheet).setValue('2099-06-01')
        await sheet.vm.$nextTick()
        updateItem.mockClear()

        const timeInput = sheet.get<HTMLInputElement>('input[type="time"]')
        Object.defineProperty(timeInput.element, 'validity', {
          value: { badInput: true },
        })
        await timeInput.setValue('')
        await afterAPause()

        expect(updateItem).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('waits for a custom repeat to be whole before saving it', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
          recurrenceRules: [
            { '@type': 'RecurrenceRule', frequency: 'daily', interval: 2 },
          ],
          repeatFrom: 'due',
        })
        const every = sheet.get('#task-due-item-1-interval')

        await every.setValue('')
        await afterAPause()
        await every.setValue('100')
        await afterAPause()
        expect(updateItem).not.toHaveBeenCalled()

        await every.setValue('3')
        await afterAPause()
        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          {
            recurrenceRules: [
              expect.objectContaining({ frequency: 'daily', interval: 3 }),
            ],
            repeatFrom: 'due',
          },
          expect.anything()
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('saves the rest while a custom repeat is unfinished, and says so on closing', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const showError = vi.spyOn(useNotificationsStore(), 'showError')
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
          recurrenceRules: [
            { '@type': 'RecurrenceRule', frequency: 'daily', interval: 2 },
          ],
          repeatFrom: 'due',
        })

        await sheet.get('#task-due-item-1-interval').setValue('')
        await dateField(sheet).setValue('2099-06-01')
        await afterAPause()
        expect(updateItem).toHaveBeenCalledWith(
          taskList.id,
          'item-1',
          {
            due: '2099-06-01T09:30:00',
            showWithoutTime: false,
          },
          expect.anything()
        )

        sheet.unmount()
        expect(showError).toHaveBeenCalledWith(
          expect.stringContaining('repeat wasn’t saved')
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('leaves the due date alone when only the reminder changed', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const setAlert = vi
          .spyOn(useTaskAlertsStore(), 'setAlert')
          .mockResolvedValue(undefined)
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
        })

        await sheet.get('#task-due-item-1-remind').setValue('-PT15M')
        await afterAPause()

        expect(updateItem).not.toHaveBeenCalled()
        expect(setAlert).toHaveBeenCalledWith(
          taskList.workspaceId,
          taskList.id,
          'item-1',
          '-PT15M'
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('sends only the repeat when only that changed', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        const sheet = open({
          due: '2099-05-04T09:30:00',
          showWithoutTime: false,
        })

        await sheet.get('#task-due-item-1-repeat').setValue('daily')
        await afterAPause()

        expect(updateItem).toHaveBeenCalledExactlyOnceWith(
          taskList.id,
          'item-1',
          {
            recurrenceRules: [expect.objectContaining({ frequency: 'daily' })],
            repeatFrom: 'due',
          },
          expect.anything()
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('leaves a saved repeat alone when only the time changed', async () => {
      vi.useFakeTimers()
      try {
        const updateItem = spyUpdate()
        // The keys in the order the database gives them back
        const stored = JSON.parse(
          '[{"@type": "RecurrenceRule", "byDay": [{"day": "tu", "@type": "NDay"}], "frequency": "weekly"}]'
        )
        const sheet = open({
          due: '2099-05-05T09:30:00',
          recurrenceRules: stored,
          repeatFrom: 'due',
        })

        await sheet.get('input[type="time"]').setValue('10:00')
        await afterAPause()

        expect(updateItem).toHaveBeenCalledExactlyOnceWith(
          taskList.id,
          'item-1',
          { due: '2099-05-05T10:00:00', showWithoutTime: false },
          expect.anything()
        )
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('assignee', () => {
    async function openAssignees(item: Partial<PoolTaskItem> = {}) {
      const sheet = open(item)
      await sheet.get('[data-testid="task-sheet-assignee"]').trigger('click')
      await flushPromises()
      return sheet
    }

    it('assigns the person picked', async () => {
      const updateItem = spyUpdate()
      const sheet = await openAssignees()

      sheet.findComponent(TaskAssigneeChooser).vm.$emit('pick', 'user-2')
      await flushPromises()

      expect(updateItem).toHaveBeenCalledWith(
        taskList.id,
        'item-1',
        {
          assigneeUserId: 'user-2',
        },
        undefined
      )
      expect(sheet.findComponent(TaskAssigneeChooser).exists()).toBe(false)
    })

    it('sends nothing when the task already has that person', async () => {
      const updateItem = spyUpdate()
      const sheet = await openAssignees({ assigneeUserId: 'user-2' })

      sheet.findComponent(TaskAssigneeChooser).vm.$emit('pick', 'user-2')
      await flushPromises()

      expect(updateItem).not.toHaveBeenCalled()
    })

    it('folds the list open and closed from its row, leaving the cursor on the person who has it', async () => {
      const sheet = open()
      const toggle = sheet.get('[data-testid="task-sheet-assignee"]')

      await toggle.trigger('click')
      await flushPromises()
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true')

      await toggle.trigger('click')
      expect(sheet.findComponent(TaskAssigneeChooser).exists()).toBe(false)
      expect(toggle.attributes('aria-expanded')).toBe('false')
    })

    it('names the row by what it is for', () => {
      const sheet = open({ assigneeUserId: 'user-1' })

      expect(
        sheet
          .get('[data-testid="task-sheet-assignee"]')
          .attributes('aria-label')
      ).toBe('Assigned to You')
    })

    it('folds the list on Escape before closing the sheet', async () => {
      const sheet = await openAssignees()

      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
      await flushPromises()
      expect(sheet.findComponent(TaskAssigneeChooser).exists()).toBe(false)
      expect(sheet.emitted('close')).toBeUndefined()
      expect(document.activeElement).toBe(
        sheet.get('[data-testid="task-sheet-assignee"]').element
      )
    })
  })

  it('closes on Escape when the cursor has left it', async () => {
    const sheet = open()
    ;(document.activeElement as HTMLElement | null)?.blur()

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )

    expect(sheet.emitted('close')).toHaveLength(1)
  })

  describe('save status', () => {
    function syncState(state: { pending: boolean; failed: boolean }) {
      const current = ref({
        ...state,
        contested: false,
        changedByOthers: false,
        changedBy: null,
      })
      const syncStatus = useSyncStatusStore()
      vi.spyOn(syncStatus, 'objectState').mockImplementation(
        () => current.value
      )
      syncStatus.connection = 'connected'
      return current
    }

    function status(sheet: VueWrapper) {
      return sheet.find('[data-testid="task-sheet-status"]').text()
    }

    it('says nothing before anything changed', () => {
      syncState({ pending: false, failed: false })

      expect(status(open())).toBe('')
    })

    it('says nothing for a task still being added, that was only opened', async () => {
      syncState({ pending: true, failed: false })

      const sheet = open()
      await flushPromises()

      expect(status(sheet)).toBe('')
    })

    async function changeSomething(sheet: VueWrapper) {
      spyUpdate()
      await sheet.get('[data-testid="task-sheet-note"]').setValue('Oat')
      await sheet.get('[data-testid="task-sheet-note"]').trigger('blur')
    }

    it('says a change is saving, then that it is saved', async () => {
      const state = syncState({ pending: false, failed: false })
      const sheet = open()
      await changeSomething(sheet)

      state.value = { ...state.value, pending: true }
      await flushPromises()
      expect(status(sheet)).toBe('Saving…')

      state.value = { ...state.value, pending: false }
      await flushPromises()
      expect(status(sheet)).toBe('Saved')
    })

    it('says a change waits for a connection', async () => {
      const state = syncState({ pending: false, failed: false })
      const sheet = open()
      await changeSomething(sheet)
      useSyncStatusStore().connection = 'offline'

      state.value = { ...state.value, pending: true }
      await flushPromises()

      expect(status(sheet)).toBe('Saved here, will sync when online')
    })
  })

  describe('a change the server turned down', () => {
    const path = `/task-lists/${taskList.id}/items/item-1`

    function rejected(overrides: Partial<Rejection> = {}): Rejection {
      return {
        id: 'rejection-1',
        label: null,
        reason: 'Not a member',
        method: 'PUT',
        path,
        body: { assignee_user_id: 'u-2' },
        objectType: 'taskItem',
        objectId: 'item-1',
        rejectedAt: Date.now(),
        changes: { assigneeUserId: 'u-2' },
        base: { assigneeUserId: null },
        ...overrides,
      }
    }

    function failure(sheet: VueWrapper) {
      return sheet.find('[data-testid="task-sheet-failure"]')
    }

    function status(sheet: VueWrapper) {
      return sheet.find('[data-testid="task-sheet-status"]').text()
    }

    it('says so in the header too, until that part is changed since', async () => {
      const sheet = open()
      useCommandQueueStore().rejections = [rejected()]
      await flushPromises()
      expect(status(sheet)).toBe('Couldn’t save')

      useObjectPoolStore().addPending('taskItem', 'item-1', {
        assigneeUserId: 'u-3',
      })
      await flushPromises()

      expect(status(sheet)).not.toBe('Couldn’t save')
    })

    it('says the retry is saving', async () => {
      const queue = useCommandQueueStore()
      vi.spyOn(queue, 'acknowledgeRejection').mockImplementation(async (id) => {
        queue.rejections = queue.rejections.filter((r) => r.id !== id)
      })
      vi.spyOn(queue, 'enqueue').mockImplementation(
        async (_m, _p, _b, _o, options) => {
          options?.onStored?.()
          throw new CommandQueuedError()
        }
      )
      vi.spyOn(useSyncStatusStore(), 'objectState').mockReturnValue({
        pending: true,
        failed: false,
        contested: false,
        changedByOthers: false,
        changedBy: null,
      })
      useSyncStatusStore().connection = 'connected'
      const sheet = open()
      queue.rejections = [rejected()]
      await flushPromises()

      await failure(sheet).get('button[data-action="retry"]').trigger('click')
      await flushPromises()

      expect(status(sheet)).toBe('Saving…')
    })

    it('keeps the keyboard in the sheet once the banner goes', async () => {
      const queue = useCommandQueueStore()
      vi.spyOn(queue, 'acknowledgeRejection').mockImplementation(async (id) => {
        queue.rejections = queue.rejections.filter((r) => r.id !== id)
      })
      const sheet = open()
      queue.rejections = [rejected()]
      await flushPromises()
      const dismiss = failure(sheet).get('button[data-action="dismiss"]')
      ;(dismiss.element as HTMLElement).focus()

      await dismiss.trigger('click')
      await flushPromises()

      expect(failure(sheet).exists()).toBe(false)
      expect(sheet.element.contains(document.activeElement)).toBe(true)
    })

    it('says which part failed and why', async () => {
      const sheet = open()

      useCommandQueueStore().rejections = [rejected()]
      await flushPromises()

      expect(failure(sheet).text()).toContain(
        'Your assignee wasn’t saved: Not a member'
      )
    })

    it('names the part from the request, for a rejection from before changes were kept', async () => {
      const sheet = open()

      useCommandQueueStore().rejections = [
        rejected({
          body: { recurrence_rules: null },
          changes: undefined,
          base: undefined,
        }),
      ]
      await flushPromises()

      expect(failure(sheet).text()).toContain('Your repeat wasn’t saved')
      // Sent as it was, it would show nowhere until it's back: dismiss only
      expect(failure(sheet).text()).not.toContain('Retry')
    })

    it('names a reminder of this task', async () => {
      const sheet = open()

      useCommandQueueStore().rejections = [
        rejected({
          path: `${path}/alert`,
          body: { id: 'alert-1', trigger: {} },
          objectType: 'taskAlert',
          objectId: 'alert-1',
          changes: undefined,
          base: undefined,
        }),
      ]
      await flushPromises()

      expect(failure(sheet).text()).toContain('Your reminder wasn’t saved')
    })

    it('sends it again on Retry, showing it meanwhile', async () => {
      const queue = useCommandQueueStore()
      vi.spyOn(queue, 'acknowledgeRejection').mockResolvedValue()
      const enqueue = vi.spyOn(queue, 'enqueue').mockImplementation((...args) =>
        showingChange(args, async () => {
          throw new CommandQueuedError()
        })
      )
      const sheet = open()
      queue.rejections = [rejected()]
      await flushPromises()

      await failure(sheet).get('button[data-action="retry"]').trigger('click')
      await flushPromises()
      expect(enqueue).toHaveBeenCalledWith(
        'PUT',
        path,
        { assignee_user_id: 'u-2' },
        expect.objectContaining({ objectId: 'item-1' }),
        expect.anything()
      )
      expect(
        useObjectPoolStore().get('taskItem', 'item-1')?.assigneeUserId
      ).toBe('u-2')
    })

    it('puts it away on Dismiss', async () => {
      const queue = useCommandQueueStore()
      const acknowledge = vi
        .spyOn(queue, 'acknowledgeRejection')
        .mockResolvedValue()
      const sheet = open()
      queue.rejections = [rejected()]
      await flushPromises()

      await failure(sheet).get('button[data-action="dismiss"]').trigger('click')

      expect(acknowledge).toHaveBeenCalledWith('rejection-1')
    })

    it('goes once the part has been changed since', async () => {
      const sheet = open()
      useCommandQueueStore().rejections = [rejected()]
      await flushPromises()

      useObjectPoolStore().addPending('taskItem', 'item-1', {
        assigneeUserId: 'u-3',
      })
      await flushPromises()

      expect(failure(sheet).exists()).toBe(false)
    })

    it('leaves out another task’s', async () => {
      const sheet = open()

      useCommandQueueStore().rejections = [
        rejected({ objectId: 'item-2', path: `${path}2` }),
      ]
      await flushPromises()

      expect(failure(sheet).exists()).toBe(false)
    })
  })
})
