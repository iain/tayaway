import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { changedFields } from '@/utils/changedFields'
import { peopleOn } from '@/utils/expenseParticipants'
import { useMutation } from '@/composables/useMutation'
import { useAuthStore } from './auth'
import { useObjectPoolStore } from './objectPool'
import { createRef, destroyRef, overlayRef } from './optimisticChanges'
import type { OptimisticRef, PendingOverlay } from '@/api/commandDb'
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

function factorByUserId(people: ExpenseParticipantInput[]) {
  return new Map(people.map(({ userId, factor }) => [userId, factor]))
}

// Makes the changes the user made to the participants they saw in those
// there are now, as the server does. No participants means that everyone
// shares, so there is no one to add to or remove from then.
function mergeParticipants(
  wanted: ExpenseParticipantInput[],
  seen: ExpenseParticipantInput[],
  current: ExpenseParticipantInput[]
): ExpenseParticipantInput[] {
  const before = factorByUserId(seen)
  const after = factorByUserId(wanted)
  const now = factorByUserId(current)
  const merged = new Map(now)

  for (const [userId, factor] of after) {
    const added = !before.has(userId)
    const reweighted = now.has(userId) && before.get(userId) !== factor
    if (added || reweighted) {
      merged.set(userId, factor)
    }
  }
  for (const userId of before.keys()) {
    if (!after.has(userId)) {
      merged.delete(userId)
    }
  }

  if ([before, after, now, merged].every(({ size }) => size > 0)) {
    return [...merged].map(([userId, factor]) => ({ userId, factor }))
  } else {
    return wanted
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
    chosen: ExpenseParticipantInput[],
    seen?: ExpenseParticipantInput[]
  ) {
    const pool = useObjectPoolStore()
    const currentIds = pool.get('expense', expenseId)?.participantIds ?? []
    const shown = peopleOn(currentIds, (id) =>
      pool.get('expenseParticipant', id)
    )
    const inputs = mergeParticipants(chosen, seen ?? shown, shown)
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

    const wantedIds = idsOf(wanted)
    if (wantedIds.join() !== currentIds.join()) {
      const overlay: PendingOverlay = {
        changes: { participantIds: wantedIds },
      }
      // Recomputed against the latest expense, so who a partner adds meanwhile
      // shows too (SYNC-G-404). Not to or from everyone, which replaces the
      // list, as at the server.
      if (wantedIds.length > 0 && shown.length > 0) {
        // Of someone two people added, both rows
        const knownIds = currentIds.filter((id) =>
          pool.get('expenseParticipant', id)
        )
        overlay.intent = {
          name: 'expense.changeParticipants',
          args: {
            added: wantedIds.filter((id) => !knownIds.includes(id)),
            removed: knownIds.filter((id) => !wantedIds.includes(id)),
          },
        }
      }
      refs.push(overlayRef('expense', expenseId, overlay))
    }
    return { shown, wanted, refs }
  }

  async function updateExpense(
    id: string,
    data: {
      description?: string
      amount?: number
      startDate?: string
      endDate?: string
      // Only when the user changed them, with those they saw
      participants?: ExpenseParticipantInput[]
      seenParticipants?: ExpenseParticipantInput[]
    },
    // The expense as the user saw it
    seen = useObjectPoolStore().get('expense', id)
  ) {
    const { participants, seenParticipants, ...fields } = data
    // Only what the user changed, so what a partner changed in the other
    // fields survives (SYNC-G-502)
    const poolChanges: Partial<PoolExpense> = changedFields(seen, fields, [
      ['startDate', 'endDate'],
    ])
    if (participants !== undefined || Object.keys(poolChanges).length > 0) {
      const apiChanges: Record<string, unknown> = {
        description: poolChanges.description,
        amount: poolChanges.amount,
        start_date: poolChanges.startDate,
        end_date: poolChanges.endDate,
      }

      let also: OptimisticRef[] = []
      if (participants !== undefined) {
        const { shown, wanted, refs } = changedParticipants(
          id,
          participants,
          seenParticipants
        )
        apiChanges.participants = participantsForApi(wanted)
        // What a partner changes before this arrives stays too (SYNC-G-503)
        apiChanges.seen_participants = participantsForApi(shown)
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
        { also, seen }
      )
    }
  }

  async function revertExpense(id: string) {
    return await mutate('Failed to revert expense', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>(
        'POST',
        `/expenses/${id}/revert`,
        undefined,
        undefined,
        { workspaceId: useObjectPoolStore().workspaceIdOf(id) }
      )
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
