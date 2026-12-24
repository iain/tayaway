import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskListCard from './TaskListCard.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useWebSocketStore } from '@/stores/websocket'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useTaskListPrefs } from '@/composables/useTaskListPrefs'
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

  describe('an add that waits in the queue', () => {
    async function addQueued(): Promise<ReturnType<typeof vi.spyOn>> {
      const taskList = makeTaskList()
      seedPool(useObjectPoolStore(), taskList)
      vi.spyOn(useTaskItemsStore(), 'addItem').mockResolvedValue({
        itemId: crypto.randomUUID(),
        queued: true,
      })
      const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
      wrapper = mount(TaskListCard, { props: { taskList } })
      const addInput = wrapper.get('input[placeholder="Add a task…"]')
      await addInput.setValue('Milk')
      await addInput.trigger('keyup.enter')
      await flushPromises()
      return showInfo
    }

    it('says nothing while online: it goes out behind the others', async () => {
      useWebSocketStore().state = 'authenticated'

      const showInfo = await addQueued()

      expect(showInfo).not.toHaveBeenCalled()
    })

    it('says nothing right after reconnecting, while offline is still shown', async () => {
      useWebSocketStore().state = 'authenticated'
      useSyncStatusStore().connection = 'offline'

      const showInfo = await addQueued()

      expect(showInfo).not.toHaveBeenCalled()
    })

    it('says it will go when back online, when sending it failed', async () => {
      useWebSocketStore().state = 'authenticated'
      useCommandQueueStore().retryScheduled = true

      const showInfo = await addQueued()

      expect(showInfo).toHaveBeenCalledWith(
        'Task will be added when back online'
      )
    })

    it('says it will go when back online, when offline', async () => {
      useWebSocketStore().state = 'disconnected'

      const showInfo = await addQueued()

      expect(showInfo).toHaveBeenCalledWith(
        'Task will be added when back online'
      )
    })
  })

  describe('revealing a task', () => {
    it('opens a collapsed list, and History for a task done long ago', async () => {
      const taskList = makeTaskList()
      const doneLongAgo = makeTaskItem({
        taskListId: taskList.id,
        content: 'Old milk',
        completedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      })
      seedPool(useObjectPoolStore(), taskList, doneLongAgo)
      useTaskListPrefs().setListCollapsed(taskList.id, true)
      wrapper = mount(TaskListCard, {
        props: { taskList },
        attachTo: document.body,
      })
      expect(
        wrapper.get('[data-testid="history-items-list"]').isVisible()
      ).toBe(false)

      ;(wrapper.vm as unknown as { reveal(item: unknown): void }).reveal(
        doneLongAgo
      )
      await flushPromises()

      expect(useTaskListPrefs().isListCollapsed(taskList.id)).toBe(false)
      expect(
        wrapper.get('[data-testid="history-items-list"]').isVisible()
      ).toBe(true)
    })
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

    const addInput = wrapper.get('input[placeholder="Add a task…"]')
    await addInput.setValue('Milk')
    await addInput.trigger('keyup.enter')
    ;(addInput.element as HTMLInputElement).blur()

    settleAdd({ itemId: crypto.randomUUID(), queued: false })
    await flushPromises()

    expect(document.activeElement).toBe(addInput.element)
  })

  it('[SYNC-G-1013] leaves the cursor in an open task when an earlier add settles late', async () => {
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
    // The task sheet lives outside the card
    const sheetNote = document.createElement('textarea')
    document.body.append(sheetNote)
    try {
      const addInput = wrapper.get('input[placeholder="Add a task…"]')
      await addInput.setValue('Milk')
      await addInput.trigger('keyup.enter')
      sheetNote.focus()

      settleAdd({ itemId: crypto.randomUUID(), queued: true })
      await flushPromises()

      expect(document.activeElement).toBe(sheetNote)
    } finally {
      sheetNote.remove()
    }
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

    it('shows cleared tasks again when the server refuses it later', async () => {
      const taskList = makeTaskList()
      const pool = useObjectPoolStore()
      const done = makeTaskItem({
        id: 'done',
        completedAt: '2026-01-05T10:00:00.000Z',
      })
      seedPool(pool, taskList, done)
      const removed = pool.cascadeOf('taskItem', 'done')
      vi.spyOn(useTaskItemsStore(), 'clearCompleted').mockImplementation(
        async () => pool.remove('taskItem', 'done')
      )
      const card = mount(TaskListCard, { props: { taskList } })
      wrapper = card
      const cleared = () =>
        (
          card.vm as unknown as { historyItems: { id: string }[] }
        ).historyItems.map((item) => item.id)
      expect(cleared()).toEqual(['done'])
      await wrapper.get('[data-testid="list-menu-button"]').trigger('click')
      await wrapper
        .get('[data-testid="clear-completed-button"]')
        .trigger('click')
      await flushPromises()
      expect(cleared()).toEqual([])

      pool.restore(removed)
      await flushPromises()

      expect(cleared()).toEqual(['done'])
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

      const addInput = wrapper.get('input[placeholder="Add a task…"]')
      await addInput.setValue('Milk')
      await addInput.trigger('keyup.enter')

      expect(addItem).toHaveBeenCalledWith(taskList.id, 'Milk', {
        assigneeUserId: 'user-1',
      })
    })
  })
})
