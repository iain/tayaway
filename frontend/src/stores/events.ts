import { defineStore } from 'pinia'
import { nowIso } from '@/utils/date'
import { useMutation } from '@/composables/useMutation'
import { useAuthStore } from './auth'
import { useWorkspaceStore } from './workspace'
import { useObjectPoolStore } from './objectPool'
import { deviceTimezone } from '@/utils/timezone'
import type { CreateEventRequest, UpdateEventRequest } from '@/types'
import type { PoolApiResponse, PoolEvent } from '@/types/pool'

// The fields of `data` whose values differ from `current`
function changedFields<T extends object>(
  current: object | undefined,
  data: T
): Partial<T> {
  const seen = (current ?? {}) as Record<string, unknown>
  const changed: Partial<T> = {}
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined && value !== seen[key]) {
      changed[key as keyof T] = value as T[keyof T]
    }
  }
  return changed
}

// The server takes these only together: dates as a pair, a place as its
// name with its coordinates
const EVENT_FIELD_GROUPS: (keyof UpdateEventRequest)[][] = [
  ['startDate', 'endDate'],
  ['locationName', 'latitude', 'longitude'],
]

function withWholeGroups(
  changed: Partial<UpdateEventRequest>,
  data: UpdateEventRequest
): Partial<UpdateEventRequest> {
  const whole = { ...changed }
  for (const group of EVENT_FIELD_GROUPS) {
    if (group.some((field) => field in changed)) {
      for (const field of group) {
        whole[field] = data[field] as never
      }
    }
  }
  return whole
}

// Stryker disable next-line StringLiteral: the id only tells stores apart
export const useEventsStore = defineStore('events', () => {
  const { loading, error, create, update, destroy } = useMutation()

  async function createEvent(data: CreateEventRequest) {
    const eventId = crypto.randomUUID()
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
      workspaceId: useWorkspaceStore().currentWorkspaceId!,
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
          workspace_id: useWorkspaceStore().currentWorkspaceId,
        })
    )
    return { eventId, queued: result.queued }
  }

  async function updateEvent(id: string, data: UpdateEventRequest) {
    // Only what the user changed, so concurrent edits to other fields
    // survive (SYNC-G-502)
    const changed = withWholeGroups(
      changedFields(useObjectPoolStore().get('event', id), data),
      data
    )
    if (Object.keys(changed).length === 0) return
    let locationName = changed.locationName
    if (locationName === null) {
      // The server leaves the location as it is for null, and clears it for this
      locationName = ''
    }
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
          location_name: locationName,
          latitude: changed.latitude,
          longitude: changed.longitude,
          timezone: changed.timezone,
        })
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
