import { describe, it, expect, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { RouteRecordNormalized } from 'vue-router'
import { useObjectPoolStore } from '@/stores/objectPool'
import { stubSynced } from '@/test/stubSynced'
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
import { daysFromNow, mountPage, signedInPages } from '@/test/pages'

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
  useAuthStore().$patch({ account: { id: 'user-1' } as never })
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

async function headingsOn(route: RouteRecordNormalized): Promise<string[]> {
  params.id = route.path.includes('workspaces') ? 'ws-1' : 'evt-1'
  const page = await mountPage(route)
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
  it.each(signedInPages.map((route) => [route.path, route] as const))(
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

describe('Home without a current workspace', () => {
  async function homeText(serverAnswered: boolean): Promise<string> {
    setUp({}, true)
    useWorkspaceStore().currentWorkspaceId = null
    stubSynced(serverAnswered)
    const home = signedInPages.find((route) => route.name === 'home')!
    const page = await mountPage(home)
    await flushPromises()
    const text = page.text()
    page.unmount()
    return text
  }

  it('[SYNC-G-205] welcomes nobody as new while it is still being chosen', async () => {
    const text = await homeText(false)

    expect(text).toContain('Dashboard')
    expect(text).not.toContain('Welcome')
  })

  it('welcomes someone who turns out to have none', async () => {
    expect(await homeText(true)).toContain('Welcome')
  })
})

describe('[SYNC-G-205] a workspace that is still coming in', () => {
  it.each([
    ['home', 'Welcome'],
    ['chores', 'No active event'],
  ])('is not called empty on %s', async (name, empty) => {
    async function textOf(arrived: boolean): Promise<string> {
      setActivePinia(createPinia())
      useWorkspaceStore().currentWorkspaceId = 'ws-1'
      useAuthStore().$patch({ account: { id: 'user-1' } as never })
      seedPool(useObjectPoolStore(), makeWorkspace())
      vi.spyOn(useWebSocketStore(), 'isComplete').mockReturnValue(arrived)
      const page = await mountPage(
        signedInPages.find((route) => route.name === name)!
      )
      await flushPromises()
      const text = page.text()
      page.unmount()
      return text
    }

    expect(await textOf(false)).not.toContain(empty)
    expect(await textOf(true)).toContain(empty)
  })
})

async function busyOn(route: RouteRecordNormalized): Promise<number> {
  params.id = route.path.includes('workspaces') ? 'ws-1' : 'evt-1'
  const page = await mountPage(route)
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
  it.each(signedInPages.map((route) => [route.path, route] as const))(
    '%s shows its data without waiting',
    async (_path, route) => {
      setUp({}, true)

      expect(await busyOn(route)).toBe(0)
    }
  )
})
