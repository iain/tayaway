import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Component } from 'vue'
import type { RouteRecordNormalized } from 'vue-router'
import { Scope } from '@/api/scope'
import CommandPalette from '@/components/common/CommandPalette.vue'
import { useCommandPalette } from '@/composables/useCommandPalette'
import router from '@/router'
import { useAuthStore } from '@/stores/auth'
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

const params: Record<string, string> = {}
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params, query: {}, path: '/', fullPath: '/', hash: '' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: { get: () => new Promise(() => {}) },
}))

const pages = router
  .getRoutes()
  .filter((route) => route.components?.default && route.children.length === 0)
  .filter((route) =>
    router.resolve(route.path).matched.some((match) => match.meta.requiresAuth)
  )

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

// A workspace in full use: an event under way, one coming up that asks for
// an answer, one being planned with an open poll, one that ended with money
// still owed, a chore for today, a birthday and lists with a task that's due.
// The same person is in every workspace, with a role of its own.
function workspaceInUse(n: number, role: string) {
  const id = (name: string) => `${name}-${n}`
  const workspaceId = id('ws')
  const event = (name: string, start?: number, end?: number) =>
    makeEvent({
      id: id(name),
      name: `${name} of ${n}`,
      workspaceId,
      startDate: start === undefined ? null : daysFromNow(start),
      endDate: end === undefined ? null : daysFromNow(end),
      permissions: { edit: { allowed: true } },
    } as never)
  return [
    makeWorkspace({ id: workspaceId, name: `Workspace ${n}` }),
    makeMember({ id: id('me'), workspaceId, userId: 'user-1', role }),
    makeMember({
      id: id('other'),
      workspaceId,
      userId: id('user-other'),
      name: `Other ${n}`,
      birthday: `1990${daysFromNow(0).slice(4)}`,
    }),
    makeWorkspaceInvite({ id: id('invite'), workspaceId }),
    makeGuest({ id: id('guest'), workspaceId, name: `Guest ${n}` }),
    event('now', -1, 1),
    event('soon', 10, 12),
    event('planning'),
    event('past', -12, -10),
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
    }),
  ]
}

function setUp(workspaces: 'one' | 'two', empty = false): void {
  setActivePinia(createPinia())
  useWorkspaceStore().currentWorkspaceId = 'ws-1'
  useAuthStore().$patch({ user: { id: 'user-1', name: 'Alice' } as never })
  const pool = useObjectPoolStore()
  const scope = Scope.workspace('ws-1')
  if (empty) {
    pool.importObjects(workspaceInUse(1, 'owner').slice(0, 2), { scope })
  } else {
    pool.importObjects(workspaceInUse(1, 'owner'), { scope })
  }

  // The user's own rows of every workspace are there either way
  const other = workspaceInUse(2, 'member')
  pool.importObjects(other.slice(0, 2), { scope: Scope.personal() })
  if (workspaces === 'two') {
    pool.importObjects(other, { scope: Scope.workspace('ws-2') })
  }
  const socket = useWebSocketStore()
  vi.spyOn(socket, 'isComplete').mockReturnValue(true)
  vi.spyOn(socket, 'isEventComplete').mockReturnValue(true)
}

function propsOf(route: RouteRecordNormalized): Record<string, unknown> {
  const props = route.props.default
  if (typeof props === 'object') {
    return props
  } else {
    return {}
  }
}

// What a page shows, without the ids generated for its labels
async function shownBy(
  component: Component,
  props: Record<string, unknown> = {}
): Promise<string> {
  const page = mount(component, {
    props,
    attachTo: document.body,
    global: { stubs: { StaticMap: true, RouterLink: true, RouterView: true } },
  })
  await flushPromises()
  const html = document.body.innerHTML
  page.unmount()
  return html.replace(/\bv-\d+(-\d+)*\b|headlessui-[\w-]+-\d+/g, 'generated')
}

async function pageOf(route: RouteRecordNormalized): Promise<Component> {
  const load = route.components!.default as () => Promise<{
    default: Component
  }>
  return (await load()).default
}

afterEach(() => {
  document.body.innerHTML = ''
})

// jsdom has none, and the palette's list asks for it
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
)

// The app shows one workspace at a time, whatever else is on the device
describe('every page shows the same with another workspace loaded too', () => {
  it.each(pages.map((route) => [route.path, route] as const))(
    '%s',
    async (_path, route) => {
      const page = await pageOf(route)
      const props = propsOf(route)
      const ids = route.path.includes('workspaces')
        ? ['ws-1']
        : ['now-1', 'planning-1', 'past-1']
      for (const id of ids) {
        params.id = id
        params.workspaceId = 'ws-1'
        setUp('one')
        const alone = await shownBy(page, props)
        setUp('two')
        expect(await shownBy(page, props)).toBe(alone)
      }
    }
  )

  it('the dashboard and lists of a workspace with nothing in it', async () => {
    for (const name of ['home', 'events', 'tasks']) {
      const route = pages.find((page) => page.name === name)!
      const page = await pageOf(route)
      setUp('one', true)
      const alone = await shownBy(page)
      setUp('two', true)
      expect(await shownBy(page)).toBe(alone)
    }
  })

  it('the command palette', async () => {
    async function offered(): Promise<(string | null)[]> {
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
    setUp('one')
    const alone = await offered()
    expect(alone.join()).toContain('planning of 1')
    setUp('two')
    expect(await offered()).toEqual(alone)
  })
})
