import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { okResponse } from '@/test/factories'
import { useSettlementsStore } from './settlements'
import { useObjectPoolStore } from './objectPool'
import { CommandQueuedError } from '@/stores/commandQueue'
import type { ObjectTypeMap } from '@/types/pool'
import { showingChange } from '@/test/fakeQueue'
import type { ApiResponse } from '@/api/client'

function makeSettlement(
  overrides: Partial<ObjectTypeMap['settlement']> = {}
): ObjectTypeMap['settlement'] {
  return {
    id: 'settlement-1',
    objectType: 'settlement',
    eventId: 'event-1',
    userId: 'user-1',
    previousSettlementId: null,
    transferIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

// Mutable handler so individual tests can swap out behaviour.
let enqueueImpl: () => Promise<ApiResponse<unknown>> = async () =>
  okResponse({})
// The arguments of every enqueue call
let enqueued: unknown[][] = []

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      enqueue: (...args: unknown[]) => {
        enqueued.push(args)
        return showingChange(args, enqueueImpl)
      },
    }),
  }
})

describe('settlements store — deleteSettlement', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    enqueueImpl = async () => okResponse({})
  })

  it('optimistically removes the settlement from the pool immediately', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeSettlement()], { scope: Scope.workspace('test') })
    const store = useSettlementsStore()

    let presentDuringCall: boolean | undefined
    enqueueImpl = async () => {
      presentDuringCall = pool.get('settlement', 'settlement-1') !== undefined
      return okResponse({})
    }

    await store.deleteSettlement('settlement-1')

    expect(presentDuringCall).toBe(false)
    expect(pool.get('settlement', 'settlement-1')).toBeUndefined()
  })

  it('restores the settlement when the API call fails', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeSettlement()], { scope: Scope.workspace('test') })
    const store = useSettlementsStore()

    enqueueImpl = async () => {
      throw new Error('Server error')
    }

    await expect(store.deleteSettlement('settlement-1')).rejects.toThrow(
      'Server error'
    )

    expect(pool.get('settlement', 'settlement-1')).toBeDefined()
    expect(store.error).toBe('Failed to delete settlement')
  })

  it('keeps the settlement removed when the request is queued offline', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeSettlement()], { scope: Scope.workspace('test') })
    const store = useSettlementsStore()

    enqueueImpl = async () => {
      throw new CommandQueuedError()
    }

    await store.deleteSettlement('settlement-1')

    expect(pool.get('settlement', 'settlement-1')).toBeUndefined()
  })
})

describe('settlements store — markNetPaid', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    enqueueImpl = async () => okResponse({})
  })

  function makeTransfer(): ObjectTypeMap['settlementTransfer'] {
    return {
      id: 'transfer-1',
      objectType: 'settlementTransfer',
      settlementId: 'settlement-1',
      fromUserId: 'user-1',
      toUserId: 'user-2',
      amount: 1000,
      paidAt: null,
      paidByUserId: null,
      supersededAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
  }

  function markPaid() {
    return useSettlementsStore().markNetPaid({
      workspaceId: 'test',
      counterpartyUserId: 'user-2',
      expectedAmount: 1000,
      underlyingTransferIds: ['transfer-1'],
    })
  }

  it('shows the transfers paid while the request is out', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeTransfer()], { scope: Scope.workspace('test') })
    let paidDuringCall: string | null | undefined
    enqueueImpl = async () => {
      paidDuringCall = pool.get('settlementTransfer', 'transfer-1')!.paidAt
      return okResponse({})
    }

    await markPaid()

    expect(paidDuringCall).toEqual(expect.any(String))
  })

  it('says so when the server refuses', async () => {
    useObjectPoolStore().importObjects([makeTransfer()], {
      scope: Scope.workspace('test'),
    })
    enqueueImpl = async () => {
      throw new Error('Server error')
    }

    await expect(markPaid()).rejects.toThrow('Server error')

    expect(useSettlementsStore().error).toBe('Failed to settle up')
  })

  it('[SYNC-G-101] stores each overlay with the command, so the queue can show it again', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeTransfer()], { scope: Scope.workspace('test') })
    enqueued = []

    await useSettlementsStore().markNetUnpaid({
      workspaceId: 'test',
      counterpartyUserId: 'user-2',
      underlyingTransferIds: ['transfer-1'],
    })

    expect(enqueued[0]![3]).toEqual([
      expect.objectContaining({
        objectId: 'transfer-1',
        overlay: { changes: { paidAt: null, paidByUserId: null } },
      }),
    ])
  })
})
