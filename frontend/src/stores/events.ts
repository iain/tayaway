import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { changedFields } from '@/utils/changedFields'
import { useMutation } from '@/composables/useMutation'
import { useAuthStore } from './auth'
import { useWorkspaceStore } from './workspace'
import { useObjectPoolStore } from './objectPool'
import { deviceTimezone } from '@/utils/timezone'
import type { CreateEventRequest, UpdateEventRequest } from '@/types'
import type { PoolApiResponse, PoolEvent } from '@/types/pool'

// The server takes these only together: dates as a pair, a place as its
// name with its coordinates. The place's time zone goes along with it.
const EVENT_FIELD_GROUPS: (keyof UpdateEventRequest)[][] = [
  ['startDate', 'endDate'],
  ['locationName', 'latitude', 'longitude', 'timezone'],
]

// Stryker disable next-line StringLiteral: the id only tells stores apart
export const useEventsStore = defineStore('events', () => {
  const { loading, error, create, update, destroy } = useMutation()

  async function createEvent(data: CreateEventRequest) {
    const eventId = crypto.randomUUID()
    const workspaceId = useWorkspaceStore().currentWorkspaceId!
    const now = nowIso()
    const tempEvent: PoolEvent = {
      id: eventId,
      objectType: 'event',
      name: data.name,
      description: data.description ?? null,
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      locationName: data.locationName ?? null,
      latitude: data.latitude ?? null,
      longitude: data.longitude ?? null,
      // Optimistic only — the server resolves the authoritative zone and the
      // pool merge replaces this. Best guess: derived zone, else the
      // workspace default, else this device.
      timezone:
        data.timezone ??
        useWorkspaceStore().currentWorkspace?.timezone ??
        deviceTimezone(),
      workspaceId,
      userId: useAuthStore().currentUserId!,
      datePollId: null,
      attendanceIds: [],
      createdAt: now,
      updatedAt: now,
    }

    const result = await create(
      'Failed to create event',
      tempEvent,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>('POST', '/events', {
          name: data.name,
          description: data.description,
          start_date: data.startDate,
          end_date: data.endDate,
          location_name: data.locationName,
          latitude: data.latitude,
          longitude: data.longitude,
          timezone: data.timezone,
          id: eventId,
          workspace_id: workspaceId,
        })
    )
    return { eventId, workspaceId, queued: result.queued }
  }

  // `seen` holds the values the user had in front of them. Pass it only with
  // fields the user set: one they left alone would undo what others changed.
  async function updateEvent(
    id: string,
    data: UpdateEventRequest,
    seen: UpdateEventRequest | undefined = useObjectPoolStore().get('event', id)
  ) {
    const current = useObjectPoolStore().get('event', id)
    // Leaves out what is the same as before, so concurrent edits to other
    // fields survive (SYNC-G-502). Setting the value they saw still counts
    // when someone else has changed it since.
    const changed = {
      ...changedFields(seen, data, EVENT_FIELD_GROUPS),
      ...changedFields(current, data, EVENT_FIELD_GROUPS),
    }
    if (Object.keys(changed).length === 0) return
    await update(
      'Failed to update event',
      'event',
      id,
      changed,
      (commandQueue) =>
        commandQueue.enqueue<PoolApiResponse>('PUT', `/events/${id}`, {
          name: changed.name,
          description: changed.description,
          start_date: changed.startDate,
          end_date: changed.endDate,
          location_name: changed.locationName,
          latitude: changed.latitude,
          longitude: changed.longitude,
          timezone: changed.timezone,
        }),
      { seen }
    )
  }

  async function deleteEvent(id: string) {
    await destroy('Failed to delete event', 'event', id, (commandQueue) =>
      commandQueue.enqueue('DELETE', `/events/${id}`)
    )
  }

  function $reset() {
    loading.value = false
    error.value = null
  }

  return {
    loading,
    error,
    createEvent,
    updateEvent,
    deleteEvent,
    $reset,
  }
})
