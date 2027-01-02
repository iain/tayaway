import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useObjectPoolStore } from '@/stores/objectPool'
import {
  makeEvent,
  makeExpense,
  makeSettlement,
  makeSettlementTransfer,
  seedPool,
} from '@/test/factories'
import { useOpenExpenses } from './useOpenExpenses'

describe('useOpenExpenses', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('counts an expense that was never settled as open', () => {
    const pool = useObjectPoolStore()
    seedPool(
      pool,
      makeEvent({ id: 'evt-1' }),
      makeExpense({ id: 'exp-1', eventId: 'evt-1', settlementId: null })
    )

    const { hasOpenExpenses } = useOpenExpenses()

    expect(hasOpenExpenses('evt-1')).toBe(true)
  })

  it('counts a settled but unpaid transfer as open', () => {
    const pool = useObjectPoolStore()
    seedPool(
      pool,
      makeEvent({ id: 'evt-1' }),
      makeExpense({ id: 'exp-1', eventId: 'evt-1', settlementId: 'settle-1' }),
      makeSettlement({ id: 'settle-1', eventId: 'evt-1' }),
      makeSettlementTransfer({ settlementId: 'settle-1', paidAt: null })
    )

    const { hasOpenExpenses } = useOpenExpenses()

    expect(hasOpenExpenses('evt-1')).toBe(true)
  })

  it('is closed once every expense is settled and every transfer paid', () => {
    const pool = useObjectPoolStore()
    seedPool(
      pool,
      makeEvent({ id: 'evt-1' }),
      makeExpense({ id: 'exp-1', eventId: 'evt-1', settlementId: 'settle-1' }),
      makeSettlement({ id: 'settle-1', eventId: 'evt-1' }),
      makeSettlementTransfer({
        settlementId: 'settle-1',
        paidAt: '2026-06-01T10:00:00.000Z',
      })
    )

    const { hasOpenExpenses } = useOpenExpenses()

    expect(hasOpenExpenses('evt-1')).toBe(false)
  })

  it('ignores superseded transfers, which no longer represent a debt', () => {
    const pool = useObjectPoolStore()
    seedPool(
      pool,
      makeEvent({ id: 'evt-1' }),
      makeExpense({ id: 'exp-1', eventId: 'evt-1', settlementId: 'settle-1' }),
      makeSettlement({ id: 'settle-1', eventId: 'evt-1' }),
      makeSettlementTransfer({
        settlementId: 'settle-1',
        paidAt: null,
        supersededAt: '2026-06-01T10:00:00.000Z',
      })
    )

    const { hasOpenExpenses } = useOpenExpenses()

    expect(hasOpenExpenses('evt-1')).toBe(false)
  })

  it('treats an event with no expenses at all as closed', () => {
    const pool = useObjectPoolStore()
    seedPool(pool, makeEvent({ id: 'evt-1' }))

    const { hasOpenExpenses } = useOpenExpenses()

    expect(hasOpenExpenses('evt-1')).toBe(false)
  })

  it('counts the unsettled expenses of each event', () => {
    seedPool(
      useObjectPoolStore(),
      makeExpense({ id: 'exp-1', eventId: 'evt-1', settlementId: null }),
      makeExpense({ id: 'exp-2', eventId: 'evt-1', settlementId: null }),
      makeExpense({ id: 'exp-3', eventId: 'evt-1', settlementId: 'settle-1' }),
      makeExpense({ id: 'exp-4', eventId: 'evt-2', settlementId: null }),
      makeExpense({ id: 'exp-5', eventId: 'evt-3', settlementId: 'settle-1' })
    )

    const { unsettledExpenseCountByEvent } = useOpenExpenses()

    expect([...unsettledExpenseCountByEvent.value].sort()).toEqual([
      ['evt-1', 2],
      ['evt-2', 1],
    ])
  })

  it('counts the unpaid transfers of each event, once their settlement is known', () => {
    const time = '2026-06-01T10:00:00.000Z'
    seedPool(
      useObjectPoolStore(),
      makeSettlement({ id: 'settle-1', eventId: 'evt-1' }),
      makeSettlement({ id: 'settle-2', eventId: 'evt-2' }),
      makeSettlementTransfer({ id: 't-1', settlementId: 'settle-1' }),
      makeSettlementTransfer({ id: 't-2', settlementId: 'settle-1' }),
      makeSettlementTransfer({
        id: 't-3',
        settlementId: 'settle-1',
        paidAt: time,
      }),
      makeSettlementTransfer({ id: 't-4', settlementId: 'settle-2' }),
      makeSettlementTransfer({
        id: 't-5',
        settlementId: 'settle-2',
        supersededAt: time,
      }),
      makeSettlementTransfer({ id: 't-6', settlementId: 'not-here-yet' })
    )

    const { unpaidTransferCountByEvent } = useOpenExpenses()

    expect([...unpaidTransferCountByEvent.value].sort()).toEqual([
      ['evt-1', 2],
      ['evt-2', 1],
    ])
  })
})
