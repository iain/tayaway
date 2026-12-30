import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { RouteRecordNormalized } from 'vue-router'
import { Scope } from '@/api/scope'
import CommandPalette from '@/components/common/CommandPalette.vue'
import { useCommandPalette } from '@/composables/useCommandPalette'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import {
  makeAttendance,
  makeChore,
  makeChoreAssignment,
  makeChoreRoster,
  makeDatePoll,
  makeDateRange,
  makeEvent,
  makeExpense,
  makeExpenseParticipant,
  makeGuest,
  makeMember,
  makeSettlement,
  makeSettlementTransfer,
  makeTaskItem,
  makeTaskList,
  makeWorkspace,
  makeWorkspaceInvite,
} from '@/test/factories'
import { daysFromNow, mountPage, signedInPages } from '@/test/pages'

const params: Record<string, string> = { workspaceId: 'ws-1' }
let query: Record<string, string> = {}
const { replace } = vi.hoisted(() => ({ replace: vi.fn() }))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params, query, path: '/', fullPath: '/', hash: '' }),
  useRouter: () => ({ push: vi.fn(), replace, back: vi.fn() }),
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: { get: () => new Promise(() => {}) },
}))

// The user's own rows of a workspace, there whether it's loaded or not. They
// have a role of their own in each.
function ownRowsOf(n: number, role: string) {
  const workspaceId = `ws-${n}`
  return [
    makeWorkspace({ id: workspaceId, name: `Workspace ${n}` }),
    makeMember({ id: `me-${n}`, workspaceId, userId: 'user-1', role }),
  ]
}

// The rest of a workspace in full use: an event under way, one coming up that
// asks for an answer, one being planned with an open poll, one that ended with
// money still owed, a chore for today, a birthday and a list with a task that's
// due.
function contentOf(n: number) {
  const id = (name: string) => `${name}-${n}`
  const workspaceId = id('ws')
  const event = (
    name: string,
    startDate: string | null,
    endDate: string | null
  ) =>
    makeEvent({
      id: id(name),
      name: `${name} of ${n}`,
      workspaceId,
      startDate,
      endDate,
      permissions: { edit: { allowed: true } },
    } as never)
  return [
    makeMember({
      id: id('other'),
      workspaceId,
      userId: id('user-other'),
      name: `Other ${n}`,
      birthday: `1990${daysFromNow(0).slice(4)}`,
    }),
    makeWorkspaceInvite({ id: id('invite'), workspaceId }),
    makeGuest({ id: id('guest'), workspaceId, name: `Guest ${n}` }),
    event('now', daysFromNow(-1), daysFromNow(1)),
    event('soon', daysFromNow(10), daysFromNow(12)),
    event('planning', null, null),
    event('past', daysFromNow(-12), daysFromNow(-10)),
    makeDatePoll({
      id: id('poll'),
      eventId: id('planning'),
      deadline: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      dateRangeIds: [id('range')],
    }),
    makeDateRange({
      id: id('range'),
      datePollId: id('poll'),
      startDate: daysFromNow(20),
      endDate: daysFromNow(22),
    }),
    makeAttendance({
      id: id('attendance'),
      eventId: id('now'),
      userId: 'user-1',
      status: 'going',
    }),
    makeChoreRoster({ id: id('roster'), eventId: id('now') }),
    makeChore({
      id: id('chore'),
      choreRosterId: id('roster'),
      name: `Dishes ${n}`,
      time: null,
    }),
    makeChoreAssignment({
      id: id('assignment'),
      choreId: id('chore'),
      attendanceId: id('attendance'),
      userId: 'user-1',
      date: daysFromNow(0),
    }),
    makeExpense({
      id: id('expense'),
      eventId: id('past'),
      userId: id('user-other'),
      createdByUserId: id('user-other'),
      settlementId: id('settlement'),
    }),
    makeExpenseParticipant({ id: id('share'), expenseId: id('expense') }),
    makeSettlement({ id: id('settlement'), eventId: id('past') }),
    makeSettlementTransfer({
      id: id('transfer'),
      settlementId: id('settlement'),
      fromUserId: 'user-1',
      toUserId: id('user-other'),
    }),
    makeTaskList({ id: id('list'), workspaceId, name: `Groceries ${n}` }),
    makeTaskItem({
      id: id('task'),
      taskListId: id('list'),
      content: `Milk ${n}`,
      due: daysFromNow(0),
    }),
  ]
}

function setUp(options: { otherLoaded: boolean; empty: boolean }): void {
  setActivePinia(createPinia())
  useWorkspaceStore().currentWorkspaceId = 'ws-1'
  useAuthStore().$patch({ account: { id: 'user-1', name: 'Alice' } as never })

  const pool = useObjectPoolStore()
  const own = [...ownRowsOf(1, 'owner'), ...ownRowsOf(2, 'member')]
  pool.importObjects(own, { scope: Scope.personal() })
  if (!options.empty) {
    pool.importObjects(contentOf(1), { scope: Scope.workspace('ws-1') })
  }
  if (options.otherLoaded) {
    pool.importObjects(contentOf(2), { scope: Scope.workspace('ws-2') })
  }

  const socket = useWebSocketStore()
  vi.spyOn(socket, 'isComplete').mockReturnValue(true)
  vi.spyOn(socket, 'isEventComplete').mockReturnValue(true)
}

// The ids a page is tried with, for the ones that are about something
function idsFor(path: string): string[] {
  if (path.startsWith('/events/:id')) {
    return ['now-1', 'planning-1', 'past-1']
  } else {
    return ['ws-1']
  }
}

// What a page shows, without the ids generated for its labels
async function shownBy(route: RouteRecordNormalized): Promise<string> {
  const page = await mountPage(route)
  await flushPromises()
  const html = document.body.innerHTML
  page.unmount()
  return html.replace(/\bv-\d+(-\d+)*\b|headlessui-[\w-]+-\d+/g, 'generated')
}

// What the command palette offers for a letter in every name
async function offeredByPalette(): Promise<(string | null)[]> {
  const { isOpen, open } = useCommandPalette()
  const palette = mount(CommandPalette, { attachTo: document.body })
  open()
  await flushPromises()
  const input = document.body.querySelector('input')!
  input.value = 'i'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
  const options = [...document.body.querySelectorAll('[role="option"]')]
  const texts = options.map((option) => option.textContent)
  isOpen.value = false
  palette.unmount()
  return texts
}

async function expectSameWithOtherLoaded(
  show: () => Promise<unknown>,
  { empty = false } = {}
): Promise<void> {
  setUp({ otherLoaded: false, empty })
  const alone = await show()
  setUp({ otherLoaded: true, empty })
  expect(await show()).toEqual(alone)
}

// jsdom has none, and the palette's list asks for it
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
)

afterEach(() => {
  document.body.innerHTML = ''
  query = {}
})

// The app shows one workspace at a time, whatever else is on the device
describe('with another workspace loaded too, it shows the same', () => {
  it.each(signedInPages.map((route) => [route.path, route] as const))(
    'on %s',
    async (path, route) => {
      for (const id of idsFor(path)) {
        params.id = id
        await expectSameWithOtherLoaded(() => shownBy(route))
      }
    }
  )

  it.each(['home', 'events', 'tasks'])(
    'on %s, for a workspace with nothing in it',
    async (name) => {
      const route = signedInPages.find((page) => page.name === name)!
      await expectSameWithOtherLoaded(() => shownBy(route), { empty: true })
    }
  )

  it('in Planned', async () => {
    query = { view: 'planned' }
    const tasks = signedInPages.find((page) => page.name === 'tasks')!
    setUp({ otherLoaded: false, empty: false })
    expect(await shownBy(tasks)).toContain('Milk 1')
    await expectSameWithOtherLoaded(() => shownBy(tasks))
  })

  // Such as one gone Forward to, after a switch
  it("with the address of the other's task", async () => {
    query = { task: 'task-2' }
    const tasks = signedInPages.find((page) => page.name === 'tasks')!
    await expectSameWithOtherLoaded(() => shownBy(tasks))

    // It is still there, so no message says otherwise
    vi.spyOn(useWebSocketStore(), 'caughtUpScopes', 'get').mockReturnValue([
      Scope.personal(),
      Scope.workspace('ws-1'),
    ])
    useWebSocketStore().state = 'authenticated'
    const showInfo = vi.spyOn(useNotificationsStore(), 'showInfo')
    await shownBy(tasks)
    expect(showInfo).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith({ query: {} })
  })

  it('in the command palette', async () => {
    setUp({ otherLoaded: false, empty: false })
    expect((await offeredByPalette()).join()).toContain('planning of 1')
    await expectSameWithOtherLoaded(offeredByPalette)
  })
})
