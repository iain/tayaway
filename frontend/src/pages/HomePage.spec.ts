import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  mount,
  RouterLinkStub,
  type VueWrapper,
} from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import {
  makeAttendance,
  makeEvent,
  makeExpense,
  makeSettlement,
  makeSettlementTransfer,
  makeWorkspace,
  seedPool,
} from '@/test/factories'
import { localIsoDate } from '@/utils/date'
import HomePage from './HomePage.vue'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

enableAutoUnmount(afterEach)

function mountPage(): VueWrapper {
  return mount(HomePage, {
    global: {
      stubs: { RouterLink: RouterLinkStub, CreateEventWizard: true },
    },
  })
}

// The list item that shows the event with this name
function cardOf(page: VueWrapper, eventName: string): string {
  const card = page.findAll('li').find((li) => li.text().includes(eventName))
  return card!.text()
}

describe('HomePage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 5, 15, 12), toFake: ['Date'] })
    setActivePinia(createPinia())
    seedPool(useObjectPoolStore(), makeWorkspace({ id: 'ws-1' }))
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders the dashboard title', () => {
    expect(mountPage().text()).toContain('Dashboard')
  })

  it('counts who is going to each current event, without those who declined', () => {
    const today = localIsoDate()
    const current = { workspaceId: 'ws-1', startDate: today, endDate: today }
    seedPool(
      useObjectPoolStore(),
      makeEvent({ ...current, id: 'evt-1', name: 'Camping' }),
      makeEvent({ ...current, id: 'evt-2', name: 'Sailing' }),
      makeEvent({ ...current, id: 'evt-3', name: 'Skiing' }),
      makeAttendance({ id: 'a-1', eventId: 'evt-1', userId: 'u-1' }),
      makeAttendance({ id: 'a-2', eventId: 'evt-1', userId: 'u-2' }),
      makeAttendance({
        id: 'a-3',
        eventId: 'evt-1',
        userId: 'u-3',
        status: 'declined',
      }),
      makeAttendance({ id: 'a-4', eventId: 'evt-2', userId: 'u-1' })
    )

    const page = mountPage()

    expect(cardOf(page, 'Camping')).toContain('2 attending')
    expect(cardOf(page, 'Sailing')).toContain('1 attending')
    expect(cardOf(page, 'Skiing')).toContain('0 attending')
  })

  it('shows a past event with what is still open on it, and not one that is settled and paid', () => {
    const past = {
      workspaceId: 'ws-1',
      startDate: '2026-01-01',
      endDate: '2026-01-02',
    }
    const paidAt = '2026-01-03T00:00:00.000Z'
    seedPool(
      useObjectPoolStore(),
      makeEvent({ ...past, id: 'evt-1', name: 'Camping' }),
      makeEvent({ ...past, id: 'evt-2', name: 'Sailing' }),
      makeExpense({ id: 'e-1', eventId: 'evt-1', settlementId: null }),
      makeExpense({ id: 'e-2', eventId: 'evt-1', settlementId: null }),
      makeSettlement({ id: 's-1', eventId: 'evt-1' }),
      makeSettlementTransfer({ id: 't-1', settlementId: 's-1', paidAt: null }),
      makeSettlement({ id: 's-2', eventId: 'evt-2' }),
      makeSettlementTransfer({ id: 't-2', settlementId: 's-2', paidAt })
    )

    const page = mountPage()

    expect(cardOf(page, 'Camping')).toContain('2 unsettled')
    expect(cardOf(page, 'Camping')).toContain('1 unpaid')
    expect(page.text()).not.toContain('Sailing')
  })
})
