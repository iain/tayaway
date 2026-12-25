import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import PlannedTasks from './PlannedTasks.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useAuthStore } from '@/stores/auth'
import { useWorkspaceStore } from '@/stores/workspace'
import {
  makeTaskItem,
  makeTaskList,
  makeWorkspace,
  seedPool,
} from '@/test/factories'
import type { PoolTaskItem } from '@/types/pool'

// Tuesday 12 January 2027, 12:00 in Amsterdam
const NOW = new Date('2027-01-12T11:00:00.000Z')

describe('PlannedTasks', () => {
  let wrapper: VueWrapper | undefined
  const workspace = makeWorkspace({ timezone: 'Europe/Amsterdam' })
  const shop = makeTaskList({
    id: 'shop',
    workspaceId: workspace.id,
    name: 'Shop',
  })
  const elsewhere = makeTaskList({
    id: 'elsewhere',
    workspaceId: 'other-ws',
    name: 'Elsewhere',
  })

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true })
    setActivePinia(createPinia())
    useWorkspaceStore().currentWorkspaceId = workspace.id
    useAuthStore().account = {
      id: 'me',
      email: 'me@example.com',
      name: 'Me',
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
    vi.useRealTimers()
  })

  function task(overrides: Partial<PoolTaskItem>): PoolTaskItem {
    return makeTaskItem({
      id: crypto.randomUUID(),
      taskListId: shop.id,
      due: '2027-01-13T00:00:00',
      showWithoutTime: true,
      ...overrides,
    })
  }

  function render(items: PoolTaskItem[], assignedToMe = false) {
    seedPool(useObjectPoolStore(), workspace, shop, elsewhere, ...items)
    wrapper = mount(PlannedTasks, { props: { assignedToMe } })
    return wrapper
  }

  function headings(view: VueWrapper) {
    return view.findAll('[data-testid="planned-group"] h2').map((h) => h.text())
  }

  it('shows the workspace’s dated tasks by when they’re due, each with its list', () => {
    const view = render([
      task({ content: 'Rent', due: '2027-01-11T00:00:00' }),
      task({ content: 'Milk' }),
      task({ content: 'Undated', due: null }),
      task({ content: 'Not ours', taskListId: elsewhere.id }),
    ])

    expect(headings(view)).toEqual(['Overdue', 'Tomorrow'])
    const rows = view.findAll('[data-testid="task-item-row"]')
    expect(
      rows.map((row) => row.get('[data-testid="task-item-content"]').text())
    ).toEqual(['Rent', 'Milk'])
    expect(rows[1]!.get('[data-testid="task-item-list"]').text()).toBe('Shop')
  })

  it('puts tasks due at once in the order of their lists', () => {
    const home = makeTaskList({
      id: 'home',
      workspaceId: workspace.id,
      name: 'Home',
      position: 2,
    })
    seedPool(useObjectPoolStore(), home)
    const view = render([
      task({ content: 'Rent', taskListId: home.id, position: 1 }),
      task({ content: 'Milk', position: 5 }),
    ])

    const rows = view.findAll('[data-testid="task-item-content"]')
    expect(rows.map((row) => row.text())).toEqual(['Milk', 'Rent'])
  })

  it('says when nothing is planned', () => {
    const view = render([task({ due: null })])

    const empty = view.get('[data-testid="planned-empty"]')
    expect(empty.get('h2').text()).toBe('Nothing planned')
    expect(empty.get('p').text()).toBe('Tasks with a due date show up here.')
  })

  it('shows only your tasks with the filter on, and says when there are none', () => {
    const view = render(
      [task({ content: 'Theirs', assigneeUserId: 'them' })],
      true
    )

    const empty = view.get('[data-testid="planned-empty"]')
    expect(empty.get('h2').text()).toBe('Nothing planned for you')
    expect(empty.get('p').text()).toBe(
      'Your tasks with a due date show up here.'
    )
    expect(view.text()).not.toContain('Theirs')
  })

  it('keeps a task ticked off in place for a moment, then lets it go', async () => {
    const milk = task({ content: 'Milk' })
    const update = vi
      .spyOn(useTaskItemsStore(), 'updateItem')
      .mockImplementation(async () => {
        useObjectPoolStore().addPending('taskItem', milk.id, {
          completedAt: new Date().toISOString(),
        })
      })
    const view = render([milk])

    await view.get('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(update).toHaveBeenCalledWith(shop.id, milk.id, { completed: true })
    expect(view.text()).toContain('Milk')

    await vi.advanceTimersByTimeAsync(1000)

    expect(view.text()).not.toContain('Milk')
  })

  it('gives a task ticked off again after a failed save its whole pause', async () => {
    const milk = task({ content: 'Milk' })
    vi.spyOn(useTaskItemsStore(), 'updateItem')
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async () => {
        useObjectPoolStore().addPending('taskItem', milk.id, {
          completedAt: new Date().toISOString(),
        })
      })
    const view = render([milk])
    const toggle = (view.vm as unknown as { toggleItem: typeof tick })
      .toggleItem
    async function tick(item: PoolTaskItem): Promise<void> {
      await toggle(item)
      await flushPromises()
    }

    await tick(milk)
    await vi.advanceTimersByTimeAsync(600)
    await tick(milk)
    // Past the first tick's pause, well within the second's
    await vi.advanceTimersByTimeAsync(500)

    expect(view.text()).toContain('Milk')
  })

  it('gives the keys its order as shown, a task just ticked off included', async () => {
    const milk = task({ content: 'Milk' })
    const bread = task({ content: 'Bread', due: '2027-01-14T00:00:00' })
    vi.spyOn(useTaskItemsStore(), 'updateItem').mockImplementation(async () => {
      useObjectPoolStore().addPending('taskItem', milk.id, {
        completedAt: new Date().toISOString(),
      })
    })
    const view = render([bread, milk])
    const order = () =>
      (view.vm as unknown as { items: PoolTaskItem[] }).items.map(
        (item) => item.content
      )

    expect(order()).toEqual(['Milk', 'Bread'])
    await view.get('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(order()).toEqual(['Milk', 'Bread'])

    await vi.advanceTimersByTimeAsync(1000)

    expect(order()).toEqual(['Bread'])
  })
})
