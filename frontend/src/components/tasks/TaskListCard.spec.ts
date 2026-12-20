import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskListCard from './TaskListCard.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useTaskAlertsStore } from '@/stores/taskAlerts'
import { useAuthStore } from '@/stores/auth'
import TaskItemRow from './TaskItemRow.vue'
import { makeTaskItem, makeTaskList, seedPool } from '@/test/factories'

type Added = Awaited<
  ReturnType<ReturnType<typeof useTaskItemsStore>['addItem']>
>

describe('TaskListCard', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    wrapper?.unmount()
  })

  it('[SYNC-G-1013] puts the cursor back in the add field once an add settles, for the next item', async () => {
    const taskList = makeTaskList()
    seedPool(useObjectPoolStore(), taskList)
    let settleAdd: (value: Added) => void = () => {}
    vi.spyOn(useTaskItemsStore(), 'addItem').mockReturnValue(
      new Promise((resolve) => {
        settleAdd = resolve
      })
    )
    wrapper = mount(TaskListCard, {
      props: { taskList },
      attachTo: document.body,
    })

    const addInput = wrapper.get('input[placeholder="Add an item..."]')
    await addInput.setValue('Milk')
    await addInput.trigger('keyup.enter')
    ;(addInput.element as HTMLInputElement).blur()

    settleAdd({ itemId: crypto.randomUUID(), queued: false })
    await flushPromises()

    expect(document.activeElement).toBe(addInput.element)
  })

  it('[SYNC-G-1013] leaves an item being edited open when an earlier add settles late', async () => {
    const taskList = makeTaskList()
    seedPool(
      useObjectPoolStore(),
      taskList,
      makeTaskItem({ id: 'item-1', content: 'Rye' })
    )
    let settleAdd: (value: Added) => void = () => {}
    vi.spyOn(useTaskItemsStore(), 'addItem').mockReturnValue(
      new Promise((resolve) => {
        settleAdd = resolve
      })
    )
    wrapper = mount(TaskListCard, {
      props: { taskList },
      attachTo: document.body,
    })

    const addInput = wrapper.get('input[placeholder="Add an item..."]')
    await addInput.setValue('Milk')
    await addInput.trigger('keyup.enter')
    await wrapper.get('[data-testid="task-item-content"]').trigger('click')
    const editInput = wrapper.get('[data-testid="task-item-edit-input"]')
    ;(editInput.element as HTMLInputElement).focus()

    settleAdd({ itemId: crypto.randomUUID(), queued: true })
    await flushPromises()

    expect(wrapper.find('[data-testid="task-item-edit-input"]').exists()).toBe(
      true
    )
    expect(document.activeElement).toBe(editInput.element)
  })

  it('leaves the due date alone when only the reminder changed', async () => {
    const taskList = makeTaskList()
    seedPool(
      useObjectPoolStore(),
      taskList,
      makeTaskItem({
        id: 'item-1',
        taskListId: taskList.id,
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
      })
    )
    const updateItem = vi
      .spyOn(useTaskItemsStore(), 'updateItem')
      .mockResolvedValue(undefined)
    const setAlert = vi
      .spyOn(useTaskAlertsStore(), 'setAlert')
      .mockResolvedValue(undefined)
    wrapper = mount(TaskListCard, { props: { taskList } })

    const row = wrapper.findComponent(TaskItemRow)
    row.vm.$emit('setDue', row.props('item'), {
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
    const taskList = makeTaskList()
    seedPool(
      useObjectPoolStore(),
      taskList,
      makeTaskItem({
        id: 'item-1',
        taskListId: taskList.id,
        due: '2099-05-04T09:30:00',
        showWithoutTime: false,
      })
    )
    const updateItem = vi
      .spyOn(useTaskItemsStore(), 'updateItem')
      .mockResolvedValue(undefined)
    vi.spyOn(useTaskAlertsStore(), 'setAlert').mockResolvedValue(undefined)
    wrapper = mount(TaskListCard, { props: { taskList } })

    const daily = [{ '@type': 'RecurrenceRule', frequency: 'daily' }] as const
    const row = wrapper.findComponent(TaskItemRow)
    row.vm.$emit('setDue', row.props('item'), {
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
    const taskList = makeTaskList()
    const stored = JSON.parse(
      '[{"@type": "RecurrenceRule", "byDay": [{"day": "tu", "@type": "NDay"}], "frequency": "weekly"}]'
    )
    seedPool(
      useObjectPoolStore(),
      taskList,
      makeTaskItem({
        id: 'item-1',
        taskListId: taskList.id,
        due: '2099-05-05T09:30:00',
        recurrenceRules: stored,
        repeatFrom: 'due',
      })
    )
    const updateItem = vi
      .spyOn(useTaskItemsStore(), 'updateItem')
      .mockResolvedValue(undefined)
    vi.spyOn(useTaskAlertsStore(), 'setAlert').mockResolvedValue(undefined)
    wrapper = mount(TaskListCard, { props: { taskList } })

    const row = wrapper.findComponent(TaskItemRow)
    row.vm.$emit('setDue', row.props('item'), {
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

  describe('assignee', () => {
    beforeEach(() => {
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

    it('assigns a task picked on its row', async () => {
      const taskList = makeTaskList()
      const item = makeTaskItem({ id: 'item-1' })
      seedPool(useObjectPoolStore(), taskList, item)
      const updateItem = vi
        .spyOn(useTaskItemsStore(), 'updateItem')
        .mockResolvedValue()
      wrapper = mount(TaskListCard, { props: { taskList } })

      wrapper.findComponent(TaskItemRow).vm.$emit('assign', item, 'user-2')
      await flushPromises()

      expect(updateItem).toHaveBeenCalledWith(taskList.id, 'item-1', {
        assigneeUserId: 'user-2',
      })
    })

    it('sends nothing when the task already has that person', async () => {
      const taskList = makeTaskList()
      const item = makeTaskItem({ id: 'item-1', assigneeUserId: 'user-2' })
      seedPool(useObjectPoolStore(), taskList, item)
      const updateItem = vi
        .spyOn(useTaskItemsStore(), 'updateItem')
        .mockResolvedValue()
      wrapper = mount(TaskListCard, { props: { taskList } })

      wrapper.findComponent(TaskItemRow).vm.$emit('assign', item, 'user-2')
      await flushPromises()

      expect(updateItem).not.toHaveBeenCalled()
    })

    it("shows only one person's tasks when asked to", () => {
      const taskList = makeTaskList()
      seedPool(
        useObjectPoolStore(),
        taskList,
        makeTaskItem({ id: 'mine', content: 'Mine', assigneeUserId: 'user-1' }),
        makeTaskItem({
          id: 'theirs',
          content: 'Theirs',
          assigneeUserId: 'user-2',
        }),
        makeTaskItem({ id: 'nobodys', content: 'Nobody’s' })
      )

      wrapper = mount(TaskListCard, {
        props: { taskList, assignedToMe: true },
      })

      const contents = wrapper
        .findAll('[data-testid="task-item-content"]')
        .map((el) => el.text())
      expect(contents).toEqual(['Mine'])
    })

    it('says so when none of the tasks are theirs', () => {
      const taskList = makeTaskList()
      seedPool(
        useObjectPoolStore(),
        taskList,
        makeTaskItem({ id: 'theirs', assigneeUserId: 'user-2' })
      )

      wrapper = mount(TaskListCard, {
        props: { taskList, assignedToMe: true },
      })

      expect(wrapper.get('[data-testid="none-assigned"]').text()).toBe(
        'Nothing here is assigned to you.'
      )
    })

    it('clears only the shown tasks, not one ticked off before the filter hid it', async () => {
      const taskList = makeTaskList()
      const theirs = makeTaskItem({ id: 'theirs', assigneeUserId: 'user-2' })
      seedPool(
        useObjectPoolStore(),
        taskList,
        theirs,
        makeTaskItem({
          id: 'mine',
          assigneeUserId: 'user-1',
          completedAt: '2026-01-05T10:00:00.000Z',
        })
      )
      vi.spyOn(useTaskItemsStore(), 'updateItem').mockResolvedValue()
      const clearCompleted = vi
        .spyOn(useTaskItemsStore(), 'clearCompleted')
        .mockResolvedValue()
      vi.useFakeTimers()
      wrapper = mount(TaskListCard, { props: { taskList } })
      ;(
        wrapper.vm as unknown as { toggleItem(i: typeof theirs): void }
      ).toggleItem(theirs)
      // Past the hold, so it's no longer kept back as mid-sink
      vi.advanceTimersByTime(2000)
      vi.useRealTimers()
      await flushPromises()

      await wrapper.setProps({ assignedToMe: true })
      await wrapper.get('[data-testid="list-menu-button"]').trigger('click')
      await wrapper
        .get('[data-testid="clear-completed-button"]')
        .trigger('click')

      expect(clearCompleted).toHaveBeenCalledWith(taskList.id, ['mine'])
    })

    it('assigns what you add to the person whose tasks it shows', async () => {
      const taskList = makeTaskList()
      seedPool(useObjectPoolStore(), taskList)
      const addItem = vi
        .spyOn(useTaskItemsStore(), 'addItem')
        .mockResolvedValue({ itemId: crypto.randomUUID(), queued: false })
      wrapper = mount(TaskListCard, {
        props: { taskList, assignedToMe: true },
      })

      const addInput = wrapper.get('input[placeholder="Add an item..."]')
      await addInput.setValue('Milk')
      await addInput.trigger('keyup.enter')

      expect(addItem).toHaveBeenCalledWith(taskList.id, 'Milk', {
        assigneeUserId: 'user-1',
      })
    })
  })
})
