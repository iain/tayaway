import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { useMutation } from '@/composables/useMutation'
import { useObjectPoolStore } from './objectPool'
import { createRef, destroyRef, overlayRef } from './optimisticChanges'
import type { PoolApiResponse, PoolDateRange } from '@/types/pool'

export const useDatePollsStore = defineStore('datePolls', () => {
  const { loading, error, mutate, update } = useMutation()

  // `workspaceId` is for an event of which you may have left the workspace
  async function createPoll(
    eventId: string,
    deadline: string,
    workspaceId?: string
  ) {
    await mutate('Failed to create poll', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>(
        'POST',
        `/events/${eventId}/poll`,
        { deadline },
        undefined,
        {
          workspaceId:
            workspaceId ?? useObjectPoolStore().workspaceIdOf(eventId),
        }
      )
    )
  }

  async function closePoll(eventId: string, selectedDateRangeId: string) {
    const pool = useObjectPoolStore()
    const poll = pool.findBy('datePoll', 'eventId', eventId)
    if (!poll) throw new Error('Poll not found')

    await update(
      'Failed to close poll',
      'datePoll',
      poll.id,
      {
        status: 'resolved',
        selectedDateRangeId,
        closedAt: nowIso(),
      },
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'POST',
          `/events/${eventId}/poll/close`,
          {
            selected_date_range_id: selectedDateRangeId,
          }
        )
    )
  }

  async function reopenPoll(eventId: string, deadline: string) {
    const pool = useObjectPoolStore()
    const poll = pool.findBy('datePoll', 'eventId', eventId)
    if (!poll) throw new Error('Poll not found')

    await update(
      'Failed to reopen poll',
      'datePoll',
      poll.id,
      { status: 'open', selectedDateRangeId: null, closedAt: null, deadline },
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>(
          'POST',
          `/events/${eventId}/poll/reopen`,
          {
            deadline,
          }
        )
    )
  }

  async function addDateRange(
    eventId: string,
    startDate: string,
    endDate: string
  ) {
    const pool = useObjectPoolStore()
    const poll = pool.findBy('datePoll', 'eventId', eventId)
    if (!poll) throw new Error('Poll not found')

    const dateRange: PoolDateRange = {
      id: crypto.randomUUID(),
      objectType: 'dateRange',
      datePollId: poll.id,
      startDate,
      endDate,
      updatedAt: nowIso(),
    }

    await mutate('Failed to add date range', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>(
        'POST',
        `/events/${eventId}/poll/date-ranges`,
        { id: dateRange.id, start_date: startDate, end_date: endDate },
        [
          createRef(dateRange, pool.scopesOf(poll.id)),
          // Recomputed against the latest poll, so ranges others add
          // meanwhile stay visible (SYNC-G-404)
          overlayRef('datePoll', poll.id, {
            changes: { dateRangeIds: [...poll.dateRangeIds, dateRange.id] },
            intent: {
              name: 'datePoll.addDateRange',
              args: { dateRangeId: dateRange.id },
            },
          }),
        ]
      )
    )
  }

  async function removeDateRange(eventId: string, dateRangeId: string) {
    const pool = useObjectPoolStore()
    const poll = pool.findBy('datePoll', 'eventId', eventId)
    if (!poll) throw new Error('Poll not found')

    await mutate('Failed to remove date range', (commandQueue) =>
      commandQueue.enqueue<PoolApiResponse>(
        'DELETE',
        `/events/${eventId}/poll/date-ranges/${dateRangeId}`,
        undefined,
        [
          destroyRef('dateRange', dateRangeId),
          overlayRef('datePoll', poll.id, {
            changes: {
              dateRangeIds: poll.dateRangeIds.filter(
                (id) => id !== dateRangeId
              ),
            },
            intent: { name: 'datePoll.removeDateRange', args: { dateRangeId } },
          }),
        ]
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
    createPoll,
    closePoll,
    reopenPoll,
    addDateRange,
    removeDateRange,
    $reset,
  }
})
