import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { useAuthStore } from '@/stores/auth'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import {
  makeAttendance,
  makeChore,
  makeChoreAssignment,
  makeChoreRoster,
  makeEvent,
  makeMember,
} from '@/test/factories'
import ChoreRosterGrid from './ChoreRosterGrid.vue'
import ChoreRosterSection from './ChoreRosterSection.vue'
import EditAssignmentPopover from './EditAssignmentPopover.vue'
import EditChoreTimePopover from './EditChoreTimePopover.vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: { objects: [] } }) },
  rawApi: {},
}))

// The grid, which is the layout with the reminder times
vi.mock('@/composables/useMediaQuery', async () => {
  const { ref } = await import('vue')
  return { useMediaQuery: () => ref(true) }
})

enableAutoUnmount(afterEach)

describe('ChoreRosterSection while an editor is open', () => {
  const scope = Scope.workspace('ws-1')
  const event = makeEvent({
    id: 'evt-1',
    workspaceId: 'ws-1',
    startDate: '2099-06-01',
    endDate: '2099-06-02',
  })
  const attendance = makeAttendance({
    id: 'att-1',
    eventId: 'evt-1',
    userId: 'user-1',
    status: 'going',
  })
  const roster = makeChoreRoster({ id: 'roster-1', eventId: 'evt-1' })
  const chore = makeChore({
    id: 'chore-1',
    choreRosterId: 'roster-1',
    name: 'Dishes',
    time: '09:00',
  })
  const assignment = makeChoreAssignment({
    id: 'a-1',
    choreId: 'chore-1',
    attendanceId: 'att-1',
    userId: 'user-1',
    date: '2099-06-01',
  })

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(useWebSocketStore(), 'isEventComplete').mockReturnValue(true)
    useAuthStore().account = { id: 'user-1' } as never
    useObjectPoolStore().importObjects(
      [
        event,
        attendance,
        roster,
        chore,
        assignment,
        makeMember({ userId: 'user-1', workspaceId: 'ws-1' }),
      ],
      { scope }
    )
  })

  async function open(what: 'editChoreTime' | 'editAssignment', item: object) {
    const wrapper = mount(ChoreRosterSection, {
      props: { eventId: 'evt-1', title: 'Chores' },
      attachTo: document.body,
      global: { stubs: { RouterLink: true } },
    })
    await flushPromises()
    wrapper
      .getComponent(ChoreRosterGrid)
      .vm.$emit(what as never, item as never, document.body as never)
    await flushPromises()
    return wrapper
  }

  it('closes the reminder time and says so when the chore is removed', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    const wrapper = await open('editChoreTime', chore)
    expect(wrapper.findComponent(EditChoreTimePopover).exists()).toBe(true)

    useObjectPoolStore().remove('chore', 'chore-1')
    await flushPromises()

    expect(wrapper.findComponent(EditChoreTimePopover).exists()).toBe(false)
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      'Dishes was removed from the chores.'
    )
  })

  it('closes an assignment and says so when someone else removes it', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    const wrapper = await open('editAssignment', assignment)
    expect(wrapper.findComponent(EditAssignmentPopover).exists()).toBe(true)

    useObjectPoolStore().remove('choreAssignment', 'a-1')
    await flushPromises()

    expect(wrapper.findComponent(EditAssignmentPopover).exists()).toBe(false)
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      'This assignment was removed.'
    )
  })

  it('says nothing when its user removes the assignment', async () => {
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    vi.spyOn(useCommandQueueStore(), 'enqueue').mockImplementation(async () => {
      useObjectPoolStore().remove('choreAssignment', 'a-1')
      return { data: undefined } as never
    })
    const wrapper = await open('editAssignment', assignment)

    await wrapper
      .getComponent(EditAssignmentPopover)
      .findAll('button')
      .find((button) => button.text() === 'Remove')!
      .trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(EditAssignmentPopover).exists()).toBe(false)
    expect(showInfo).not.toHaveBeenCalled()
  })
})
