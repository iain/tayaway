import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { useMutation } from '@/composables/useMutation'
import { useAuthStore } from './auth'
import { useObjectPoolStore } from './objectPool'
import { createRef, destroyRef, overlayRef } from './optimisticChanges'
import type { OptimisticRef } from '@/api/commandDb'
import type {
  PoolApiResponse,
  PoolExpense,
  PoolExpenseParticipant,
} from '@/types/pool'

export interface ExpenseParticipantInput {
  userId: string
  factor: number
}

function newParticipant(
  expenseId: string,
  { userId, factor }: ExpenseParticipantInput
): PoolExpenseParticipant {
  const now = nowIso()
  return {
    id: crypto.randomUUID(),
    objectType: 'expenseParticipant',
    expenseId,
    userId,
    factor,
    createdAt: now,
    updatedAt: now,
  }
}

function participantsForApi(participants: PoolExpenseParticipant[]) {
  return participants.map(({ id, userId, factor }) => ({
    id,
    user_id: userId,
    factor,
  }))
}

function idsOf(objects: { id: string }[]): string[] {
  return objects.map(({ id }) => id)
}

export const useExpensesStore = defineStore('expenses', () => {
  const { loading, error, create, update, mutate } = useMutation()

  async function createExpense(
    eventId: string,
    description: string,
    amount: number,
    startDate: string,
    endDate: string,
    participants?: ExpenseParticipantInput[],
    onBehalfOfUserId?: string
  ) {
    const expenseId = crypto.randomUUID()
    const now = nowIso()
    const actorUserId = useAuthStore().currentUserId ?? null
    const subjectUserId = onBehalfOfUserId ?? actorUserId

    const tempParticipants = (participants ?? []).map((participant) =>
      newParticipant(expenseId, participant)
    )
    const tempExpense: PoolExpense = {
      id: expenseId,
      objectType: 'expense',
      eventId,
      userId: subjectUserId,
      createdByUserId: actorUserId,
      settlementId: null,
      revertsExpenseId: null,
      description,
      amount,
      startDate,
      endDate,
      participantIds: idsOf(tempParticipants),
      createdAt: now,
      updatedAt: now,
    }

    const apiBody: Record<string, unknown> = {
      event_id: eventId,
      user_id: subjectUserId,
      description,
      amount,
      start_date: startDate,
      end_date: endDate,
      id: expenseId,
    }
    if (tempParticipants.length > 0) {
      apiBody.participants = participantsForApi(tempParticipants)
    }

    const result = await create(
      'Failed to create expense',
      [tempExpense, ...tempParticipants],
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>('POST', '/expenses', apiBody)
    )

    return { expenseId, queued: result.queued }
  }

  // What turns the participants an expense shows into the wanted ones. Who
  // is on it already keeps their row and place.
  function changedParticipants(
    expenseId: string,
    inputs: ExpenseParticipantInput[]
  ) {
    const pool = useObjectPoolStore()
    const currentIds = pool.get('expense', expenseId)?.participantIds ?? []
    const shown = currentIds
      .map((id) => pool.get('expenseParticipant', id))
      .filter((row) => row !== undefined)
    const wanted: PoolExpenseParticipant[] = []
    const refs: OptimisticRef[] = []

    for (const row of shown) {
      const input = inputs.find(({ userId }) => userId === row.userId)
      if (input) {
        const { factor } = input
        wanted.push({ ...row, factor })
        if (factor !== row.factor) {
          refs.push(
            overlayRef('expenseParticipant', row.id, { changes: { factor } })
          )
        }
      } else {
        refs.push(destroyRef('expenseParticipant', row.id))
      }
    }
    for (const input of inputs) {
      if (!shown.some(({ userId }) => userId === input.userId)) {
        const created = newParticipant(expenseId, input)
        wanted.push(created)
        refs.push(createRef(created, [pool.deriveScope(created)]))
      }
    }

    const otherPeople = idsOf(wanted).join() !== currentIds.join()
    return { wanted, refs, otherPeople }
  }

  async function updateExpense(
    id: string,
    changes: {
      description?: string
      amount?: number
      startDate?: string
      endDate?: string
      participants?: ExpenseParticipantInput[]
    }
  ) {
    const apiChanges: Record<string, unknown> = {}
    if (changes.description !== undefined)
      apiChanges.description = changes.description
    if (changes.amount !== undefined) apiChanges.amount = changes.amount
    if (changes.startDate !== undefined)
      apiChanges.start_date = changes.startDate
    if (changes.endDate !== undefined) apiChanges.end_date = changes.endDate

    const poolChanges: Partial<PoolExpense> = {}
    if (changes.description !== undefined)
      poolChanges.description = changes.description
    if (changes.amount !== undefined) poolChanges.amount = changes.amount
    if (changes.startDate !== undefined)
      poolChanges.startDate = changes.startDate
    if (changes.endDate !== undefined) poolChanges.endDate = changes.endDate

    let also: OptimisticRef[] = []
    if (changes.participants !== undefined) {
      const { wanted, refs, otherPeople } = changedParticipants(
        id,
        changes.participants
      )
      if (otherPeople) {
        poolChanges.participantIds = idsOf(wanted)
      }
      // The same ones aren't sent: that would undo what a partner changed
      // meanwhile
      if (otherPeople || refs.length > 0) {
        apiChanges.participants = participantsForApi(wanted)
      }
      also = refs
    }

    await update(
      'Failed to update expense',
      'expense',
      id,
      poolChanges,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'PUT',
          `/expenses/${id}`,
          apiChanges
        ),
      { also, unseen: ['participantIds'] }
    )
  }

  async function revertExpense(id: string) {
    return await mutate('Failed to revert expense', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>('POST', `/expenses/${id}/revert`)
    )
  }

  function $reset() {
    loading.value = false
    error.value = null
  }

  return {
    loading,
    error,
    createExpense,
    updateExpense,
    revertExpense,
    $reset,
  }
})
