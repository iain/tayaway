import { Scope } from '@/api/scope'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSettlementsStore } from './settlements'
import { useObjectPoolStore } from './objectPool'
import { CommandQueuedError } from '@/stores/commandQueue'
import type { ObjectTypeMap } from '@/types/pool'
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

function okResponse<T>(data: T): ApiResponse<T> {
  return { data, status: 200 }
}

// Mutable handler so individual tests can swap out behaviour.
let enqueueImpl: () => Promise<ApiResponse<unknown>> = async () =>
  okResponse({})
// When the command counts as stored: at once, unless a test holds it
let store: (onStored: () => void) => void = (onStored) => onStored()
// The arguments of every enqueue call
let enqueued: unknown[][] = []

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      // The real queue shows the change once stored, before sending
      enqueue: vi.fn().mockImplementation((...args: unknown[]) => {
        enqueued.push(args)
        const onStored = (args[4] as { onStored?: () => void } | undefined)
          ?.onStored
        if (onStored) {
          store(onStored)
        }
        return enqueueImpl()
      }),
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
    store = (onStored) => onStored()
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

  it('[SYNC-G-101] marks the transfers paid only once the command is stored', async () => {
    const pool = useObjectPoolStore()
    pool.importObjects([makeTransfer()], { scope: Scope.workspace('test') })
    let storeNow = () => {}
    store = (onStored) => {
      storeNow = onStored
    }
    let paidBeforeStored: boolean | undefined
    enqueueImpl = async () => {
      paidBeforeStored =
        pool.get('settlementTransfer', 'transfer-1')!.paidAt !== null
      storeNow()
      return okResponse({})
    }

    await useSettlementsStore().markNetPaid({
      workspaceId: 'test',
      counterpartyUserId: 'user-2',
      expectedAmount: 1000,
      underlyingTransferIds: ['transfer-1'],
    })

    expect(paidBeforeStored).toBe(false)
    expect(pool.get('settlementTransfer', 'transfer-1')!.paidAt).not.toBeNull()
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
