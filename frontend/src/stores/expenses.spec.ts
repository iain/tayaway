import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { okResponse } from '@/test/factories'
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
