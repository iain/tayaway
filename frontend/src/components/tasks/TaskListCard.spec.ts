import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskListCard from './TaskListCard.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useTaskAlertsStore } from '@/stores/taskAlerts'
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
})
