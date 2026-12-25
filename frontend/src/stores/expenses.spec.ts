import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  makeExpense,
  makeExpenseParticipant,
  okResponse,
} from '@/test/factories'
import type { ApiResponse } from '@/api/client'
import type { PoolExpense } from '@/types/pool'
import { useExpensesStore } from './expenses'
import { useObjectPoolStore } from './objectPool'
import { CommandQueuedError } from '@/stores/commandQueue'
import { showingChange } from '@/test/fakeQueue'

let enqueue: (args: unknown[]) => Promise<ApiResponse<unknown>>

vi.mock('@/stores/commandQueue', async () => {
  const actual = await vi.importActual<typeof import('@/stores/commandQueue')>(
    '@/stores/commandQueue'
  )
  return {
    ...actual,
    useCommandQueueStore: () => ({
      enqueue: (...args: unknown[]) => enqueue(args),
    }),
  }
})

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ currentUserId: 'user-1' }),
}))

vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({ currentWorkspaceId: 'ws-1' }),
}))

interface ExpenseBody {
  participants?: { id: string; user_id: string; factor: number }[]
}

function createDinner() {
  return useExpensesStore().createExpense(
    'evt-1',
    'Dinner',
    60,
    '2026-03-01',
    '2026-03-01',
    [
      { userId: 'user-1', factor: 1 },
      { userId: 'user-2', factor: 2 },
    ]
  )
}

describe('expenses store: createExpense', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('sends the participants under the ids it shows them with', async () => {
    let body: ExpenseBody = {}
    enqueue = (args) => {
      body = args[2] as ExpenseBody
      return showingChange(args, async () => {
        throw new CommandQueuedError()
      })
    }

    const { expenseId, queued } = await createDinner()

    const pool = useObjectPoolStore()
    const expense = pool.get('expense', expenseId) as PoolExpense
    const shown = expense.participantIds.map((id) =>
      pool.get('expenseParticipant', id)
    )
    expect(queued).toBe(true)
    expect(shown).toMatchObject([
      { expenseId, userId: 'user-1', factor: 1 },
      { expenseId, userId: 'user-2', factor: 2 },
    ])
    expect(body.participants).toEqual(
      shown.map((participant) => ({
        id: participant!.id,
        user_id: participant!.userId,
        factor: participant!.factor,
      }))
    )
  })

  it('shows nothing when the change cannot be stored', async () => {
    enqueue = async () => {
      throw new Error('Storage is full')
    }

    await expect(createDinner()).rejects.toThrow('Storage is full')

    const pool = useObjectPoolStore()
    expect(pool.getAll('expense')).toEqual([])
    expect(pool.getAll('expenseParticipant')).toEqual([])
  })

  it('takes the participants away again when the server refuses', async () => {
    enqueue = (args) =>
      showingChange(args, async () => {
        throw new Error('Refused')
      })

    await expect(createDinner()).rejects.toThrow('Refused')

    const pool = useObjectPoolStore()
    expect(pool.getAll('expense')).toEqual([])
    expect(pool.getAll('expenseParticipant')).toEqual([])
  })

  it('leaves out the participants when everyone shares', async () => {
    let body: ExpenseBody = {}
    enqueue = async (args) => {
      body = args[2] as ExpenseBody
      return okResponse({ objects: [] })
    }

    await useExpensesStore().createExpense(
      'evt-1',
      'Fuel',
      30,
      '2026-03-01',
      '2026-03-01'
    )

    expect(body).not.toHaveProperty('participants')
  })
})

describe('expenses store: updateExpense', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useObjectPoolStore().importObjects([
      makeExpense({ participantIds: ['row-1', 'row-2'] }),
      makeExpenseParticipant({ id: 'row-1', userId: 'user-1', factor: 1 }),
      makeExpenseParticipant({ id: 'row-2', userId: 'user-2', factor: 1 }),
    ])
  })

  // Who the expense shows, with their factors
  function shownParticipants() {
    const pool = useObjectPoolStore()
    return pool
      .get('expense', 'exp-1')!
      .participantIds.map((id) => pool.get('expenseParticipant', id))
      .map((participant) => [participant?.userId, participant?.factor])
  }

  const changes = {
    participants: [
      { userId: 'user-2', factor: 2 },
      { userId: 'user-3', factor: 1 },
    ],
  }

  it('shows other participants before the change is sent', async () => {
    let body: ExpenseBody = {}
    enqueue = (args) => {
      body = args[2] as ExpenseBody
      return showingChange(args, async () => {
        throw new CommandQueuedError()
      })
    }

    await useExpensesStore().updateExpense('exp-1', changes)

    const pool = useObjectPoolStore()
    expect(shownParticipants()).toEqual([
      ['user-2', 2],
      ['user-3', 1],
    ])
    expect(pool.get('expenseParticipant', 'row-1')).toBeUndefined()
    expect(body.participants).toEqual([
      { id: 'row-2', user_id: 'user-2', factor: 2 },
      {
        id: pool.get('expense', 'exp-1')!.participantIds[1],
        user_id: 'user-3',
        factor: 1,
      },
    ])
  })

  it('shows the participants there were when the server refuses', async () => {
    enqueue = (args) =>
      showingChange(args, async () => {
        throw new Error('Refused')
      })

    await expect(
      useExpensesStore().updateExpense('exp-1', changes)
    ).rejects.toThrow('Refused')

    expect(shownParticipants()).toEqual([
      ['user-1', 1],
      ['user-2', 1],
    ])
    expect(useObjectPoolStore().getAll('expenseParticipant')).toHaveLength(2)
  })

  it('has no pending changes left once the server answered', async () => {
    enqueue = (args) =>
      showingChange(args, async () => okResponse({ objects: [] }))

    await useExpensesStore().updateExpense('exp-1', changes)

    const pool = useObjectPoolStore()
    expect(pool.hasPending('expense', 'exp-1')).toBe(false)
    expect(pool.hasPending('expenseParticipant', 'row-2')).toBe(false)
  })

  it('leaves the participants alone when only something else changes', async () => {
    let args: unknown[] = []
    enqueue = async (given) => {
      args = given
      return okResponse({ objects: [] })
    }

    await useExpensesStore().updateExpense('exp-1', { amount: 80 })

    expect(args[2]).toEqual({ amount: 80 })
    expect(args[3]).toMatchObject({ kind: 'update', base: { amount: 100 } })
  })

  it('sends participants changed earlier along with a later change, as that one can be refused', async () => {
    let body: ExpenseBody = {}
    enqueue = (args) => {
      body = args[2] as ExpenseBody
      return showingChange(args, async () => {
        throw new CommandQueuedError()
      })
    }
    const store = useExpensesStore()
    await store.updateExpense('exp-1', changes)
    const first = body.participants

    await store.updateExpense('exp-1', { amount: 80 })

    expect(first).toHaveLength(2)
    expect(body).toEqual({ amount: 80, participants: first })
  })

  it('sends that everyone shares, also when it does not have the participants yet', async () => {
    const pool = useObjectPoolStore()
    pool.remove('expenseParticipant', 'row-1')
    pool.remove('expenseParticipant', 'row-2')
    let args: unknown[] = []
    enqueue = async (given) => {
      args = given
      return okResponse({ objects: [] })
    }

    await useExpensesStore().updateExpense('exp-1', { participants: [] })

    expect(args[2]).toEqual({ participants: [] })
  })

  it('keeps the order there was, whatever order they were chosen in', async () => {
    enqueue = (args) =>
      showingChange(args, async () => {
        throw new CommandQueuedError()
      })

    await useExpensesStore().updateExpense('exp-1', {
      participants: [
        { userId: 'user-3', factor: 1 },
        { userId: 'user-2', factor: 1 },
        { userId: 'user-1', factor: 1 },
      ],
    })

    expect(shownParticipants().map(([userId]) => userId)).toEqual([
      'user-1',
      'user-2',
      'user-3',
    ])
  })

  it('says nothing about participants as overwritten, as their ids mean nothing to people', async () => {
    let args: unknown[] = []
    enqueue = async (given) => {
      args = given
      return okResponse({ objects: [] })
    }

    await useExpensesStore().updateExpense('exp-1', { amount: 80, ...changes })

    const [update] = args[3] as { base: object }[]
    expect(update!.base).toEqual({ amount: 100 })
  })
})
