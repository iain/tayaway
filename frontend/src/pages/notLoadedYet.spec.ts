import { describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Component } from 'vue'
import type { RouteRecordNormalized } from 'vue-router'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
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
  makeMember,
  makeSettlement,
  makeSettlementTransfer,
  makeVote,
  makeWorkspace,
  seedPool,
} from '@/test/factories'
import EmptyState from '@/components/common/EmptyState.vue'
import router from '@/router'

const params = { id: 'evt-1' }
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params, query: {}, path: '/', fullPath: '/', hash: '' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: { get: () => new Promise(() => {}) },
}))

// The first part of a first load: the core collections, nothing else yet
const CORE_TYPES = ['workspace', 'member', 'event', 'notification']

// Every page the app routes to inside the signed-in layout
const pages = router
  .getRoutes()
  .filter((route) => route.components?.default && route.children.length === 0)
  .filter((route) =>
    router.resolve(route.path).matched.some((match) => match.meta.requiresAuth)
  )

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

type Dates = { startDate?: string; endDate?: string }

// The event's own collections, as they are once they have arrived
function childrenOf(dates: Dates) {
  return [
    makeDatePoll({
      deadline: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      dateRangeIds: ['dr-1'],
    }),
    makeDateRange({ startDate: daysFromNow(10), endDate: daysFromNow(12) }),
    makeVote(),
    makeAttendance(),
    makeExpense(),
    makeExpenseParticipant(),
    makeSettlement(),
    makeSettlementTransfer({ fromUserId: 'user-1', toUserId: 'user-2' }),
    makeChoreRoster(),
    makeChore({ date: dates.startDate ?? daysFromNow(10) } as never),
    makeChoreAssignment(),
  ]
}

function setUp(dates: Dates, arrived: boolean): void {
  setActivePinia(createPinia())
  useWorkspaceStore().currentWorkspaceId = 'ws-1'
  useAuthStore().$patch({ user: { id: 'user-1' } as never })
  seedPool(
    useObjectPoolStore(),
    makeWorkspace({ memberIds: ['mem-1', 'mem-2'] }),
    makeMember({ userId: 'user-1', role: 'owner' }),
    makeMember({ id: 'mem-2', userId: 'user-2', name: 'Bob' }),
    makeEvent({
      ...dates,
      datePollId: 'poll-1',
      attendanceIds: ['att-1'],
      permissions: { edit: { allowed: true } },
    } as never)
  )
  if (arrived) {
    seedPool(useObjectPoolStore(), ...childrenOf(dates))
  }
  const socket = useWebSocketStore()
  vi.spyOn(socket, 'isComplete').mockImplementation(
    (_scope: string, type?: string) =>
      arrived || CORE_TYPES.includes(type ?? '')
  )
  vi.spyOn(socket, 'isEventComplete').mockReturnValue(arrived)
}

// What the router itself passes the page
function propsOf(route: RouteRecordNormalized): Record<string, unknown> {
  const props = route.props.default
  if (typeof props === 'object') {
    return props
  } else {
    return {}
  }
}

async function headingsOn(route: RouteRecordNormalized): Promise<string[]> {
  params.id = route.path.includes('workspaces') ? 'ws-1' : 'evt-1'
  const load = route.components!.default as () => Promise<{
    default: Component
  }>
  const page = mount((await load()).default, {
    props: propsOf(route),
    attachTo: document.body,
    global: {
      stubs: { StaticMap: true, RouterLink: true, RouterView: true },
    },
  })
  await flushPromises()
  const headings = page
    .findAllComponents(EmptyState)
    .map((empty) => empty.props('heading') as string)
  page.unmount()
  return headings
}

// What a page says before its collections arrive, it still says once they
// have: it never presents what hasn't arrived as empty
describe.each([
  ['still being planned', {}],
  ['happening now', { startDate: daysFromNow(-1), endDate: daysFromNow(1) }],
])('[SYNC-G-205 property] every page, for an event %s', (_, dates) => {
  it.each(pages.map((route) => [route.path, route] as const))(
    '%s says nothing early that its collections then contradict',
    async (_path, route) => {
      setUp(dates, false)
      const before = await headingsOn(route)
      setUp(dates, true)
      const after = await headingsOn(route)

      expect(before.filter((heading) => !after.includes(heading))).toEqual([])
    }
  )
})

async function busyOn(route: RouteRecordNormalized): Promise<number> {
  params.id = route.path.includes('workspaces') ? 'ws-1' : 'evt-1'
  const load = route.components!.default as () => Promise<{
    default: Component
  }>
  const page = mount((await load()).default, {
    props: propsOf(route),
    attachTo: document.body,
    global: {
      stubs: { StaticMap: true, RouterLink: true, RouterView: true },
    },
  })
  await flushPromises()
  let busy = page.findAll('[aria-busy="true"]').length
  if (page.text().includes('Loading')) {
    busy += 1
  }
  page.unmount()
  return busy
}

// With everything local and the network silent, no page waits on it
describe('[SYNC-G-201 property] every page, with its data local and no answer from the network', () => {
  it.each(pages.map((route) => [route.path, route] as const))(
    '%s shows its data without waiting',
    async (_path, route) => {
      setUp({}, true)

      expect(await busyOn(route)).toBe(0)
    }
  )
})
