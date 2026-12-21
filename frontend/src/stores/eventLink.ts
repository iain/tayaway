import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { useObjectPoolStore } from './objectPool'
import { useWebSocketStore } from './websocket'
import { useWorkspaceStore } from './workspace'
import type { PoolEvent } from '@/types/pool'

// A link to an event doesn't say which workspace it's in, and this device
// only holds the current one's events. For an event it lacks, the server
// says where it is, and that workspace is opened.
// See doc/workspaces/across-workspaces.md.

// asking:   the server has yet to say which workspace the event is in
// arriving: known, but this device has yet to catch up with that workspace
// settled:  the event is here, or isn't coming
interface EventLink {
  eventId: string
  workspaceId: string | null
  state: 'asking' | 'arriving' | 'settled'
  answered: boolean
}

type Answer = { workspaceId: string } | 'not there' | 'no answer'

export const useEventLinkStore = defineStore('eventLink', () => {
  const pool = useObjectPoolStore()
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()

  const current = ref<EventLink | null>(null)

  function has(eventId: string): boolean {
    return pool.get('event', eventId) !== undefined
  }

  function isFinding(eventId: string): boolean {
    return (
      current.value !== null &&
      current.value.eventId === eventId &&
      current.value.state !== 'settled'
    )
  }

  function open(eventId: string): void {
    if (has(eventId)) {
      current.value = {
        eventId,
        workspaceId: null,
        state: 'settled',
        answered: true,
      }
    } else if (!isFinding(eventId)) {
      void find(eventId)
    }
  }

  function leave(): void {
    current.value = null
  }

  async function find(eventId: string): Promise<void> {
    current.value = {
      eventId,
      workspaceId: null,
      state: 'asking',
      answered: false,
    }
    // The reactive copy, to tell whether it's still the one being opened
    const link = current.value

    const answer = await askWorkspaceOf(eventId)
    if (current.value !== link || link.state !== 'asking') return

    if (answer === 'not there') {
      link.answered = true
      link.state = 'settled'
    } else if (answer === 'no answer') {
      // It may still be a new event in the workspace that's showing
      if (socket.state === 'authenticated') {
        link.workspaceId = workspaces.currentWorkspaceId
        link.state = 'arriving'
      } else {
        link.state = 'settled'
      }
    } else {
      link.answered = true
      link.workspaceId = answer.workspaceId
      link.state = 'arriving'
      await openWorkspace(answer.workspaceId)
    }
  }

  async function askWorkspaceOf(eventId: string): Promise<Answer> {
    try {
      const { data } = await rawApi.get<{ objects: PoolEvent[] }>(
        `/events/${eventId}`,
        { silent: true }
      )
      const event = data.objects.find((object) => object.id === eventId)
      if (event) {
        return { workspaceId: event.workspaceId }
      } else {
        return 'not there'
      }
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 403 || status === 404) {
        return 'not there'
      } else {
        return 'no answer'
      }
    }
  }

  // The server only names the workspace to its members, so it can be opened
  // before the user's own list of workspaces has arrived
  async function openWorkspace(workspaceId: string): Promise<void> {
    if (workspaces.currentWorkspaceId === null) {
      await workspaces.openFromLink(workspaceId)
    } else if (workspaces.currentWorkspaceId !== workspaceId) {
      await workspaces.switchWorkspace(workspaceId)
    }
  }

  function workspaceIsShowing(): boolean {
    return (
      current.value?.state === 'arriving' &&
      current.value.workspaceId === workspaces.currentWorkspaceId &&
      socket.state === 'authenticated' &&
      socket.hasSynced
    )
  }

  // Once its workspace has loaded, the event is there or was made since
  watch(workspaceIsShowing, async (showing) => {
    const link = current.value
    if (!showing || !link) return
    if (!has(link.eventId)) {
      await socket.catchUp(`workspace:${link.workspaceId}`)
    }
    link.state = 'settled'
  })

  // The user picking another workspace goes before the link. From none, it's
  // start-up choosing, which has yet to take the link into account.
  watch(
    () => workspaces.currentWorkspaceId,
    (now, before) => {
      const link = current.value
      if (link && before !== null && now !== link.workspaceId) {
        link.answered = true
        link.state = 'settled'
      }
    }
  )

  watch(
    () => socket.state,
    (state) => {
      const link = current.value
      if (state === 'authenticated' && link?.state === 'settled') {
        if (!link.answered && !has(link.eventId)) void find(link.eventId)
      }
    }
  )

  return { open, leave, isFinding }
})
