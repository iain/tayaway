import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { statusOf } from '@/api/networkError'
import { Scope } from '@/api/scope'
import { useObjectPoolStore } from './objectPool'
import { useWebSocketStore } from './websocket'
import { useWorkspaceStore } from './workspace'
import type { PoolEvent } from '@/types/pool'

// A link to an event doesn't say which workspace it's in. The event does, and
// for one this device lacks, the server says where it is. That workspace is
// opened: while an event's page is open, its workspace is the current one, as
// changes are filed under that. See doc/workspaces/across-workspaces.md.

// asking:     the server has yet to say which workspace the event is in
// waiting:    known, but start-up has yet to settle on a workspace
// arriving:   opened, but this device has yet to catch up with it
// unanswered: the connection failed; it is asked again once that's back
interface EventLink {
  eventId: string
  workspaceId: string | null
  state: 'asking' | 'waiting' | 'arriving' | 'unanswered'
  // Whether workspaceId is the server's answer, not a guess
  answered: boolean
}

// 410: an event deleted not long ago
const NOT_THERE = [403, 404, 410]

type Answer = { workspaceId: string } | 'not there' | 'no answer'

export const useEventLinkStore = defineStore('eventLink', () => {
  const pool = useObjectPoolStore()
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()

  // The event whose page is open
  const openEventId = ref<string | null>(null)
  // Null once there is nothing left to find
  const current = ref<EventLink | null>(null)
  // The event whose page is open while the user went to another workspace
  const switchedAwayFrom = ref<string | null>(null)

  function has(eventId: string): boolean {
    return pool.get('event', eventId) !== undefined
  }

  function isFinding(eventId: string): boolean {
    return isPending(eventId) && current.value?.state !== 'unanswered'
  }

  // Being found, or waiting for a connection to be
  function isPending(eventId: string): boolean {
    return current.value?.eventId === eventId
  }

  // The server can fail to answer while connected too
  function isWaitingForConnection(eventId: string): boolean {
    return (
      isPending(eventId) &&
      current.value?.state === 'unanswered' &&
      socket.state !== 'authenticated'
    )
  }

  function open(eventId: string): void {
    openEventId.value = eventId
    switchedAwayFrom.value = null
    if (has(eventId)) {
      arrive(eventId)
    } else if (!isFinding(eventId)) {
      void find(eventId)
    }
  }

  function leave(): void {
    openEventId.value = null
    switchedAwayFrom.value = null
    current.value = null
  }

  // The event is on this device: there is nothing left to find
  function arrive(eventId: string): void {
    const event = pool.get('event', eventId)
    current.value = null
    if (event && workspaces.currentWorkspaceId === null) {
      // Start-up takes it along in its choice
      void workspaces.openFromLink(event.workspaceId)
    } else if (event && event.workspaceId !== workspaces.currentWorkspaceId) {
      void workspaces.switchWorkspace(event.workspaceId)
    }
  }

  // Such as from the cache, offline
  function foundEventId(): string | null {
    const link = current.value
    // Start-up chooses a workspace first
    if (
      link !== null &&
      has(link.eventId) &&
      workspaces.currentWorkspaceId !== null
    ) {
      return link.eventId
    } else {
      return null
    }
  }

  watch(foundEventId, (eventId) => {
    if (eventId !== null) {
      arrive(eventId)
    }
  })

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
    if (current.value === link) {
      if (answer === 'not there') {
        current.value = null
      } else if (answer !== 'no answer') {
        link.answered = true
        link.workspaceId = answer.workspaceId
        link.state = 'waiting'
      } else if (socket.state === 'authenticated') {
        // It may still be a new event in the workspace that's showing
        link.workspaceId = workspaces.currentWorkspaceId
        link.state = 'arriving'
      } else {
        link.state = 'unanswered'
      }
    }
  }

  async function askWorkspaceOf(eventId: string): Promise<Answer> {
    try {
      // Not api.get, which would file the event under the current workspace
      const { data } = await rawApi.get<{ objects: PoolEvent[] }>(
        `/events/${encodeURIComponent(eventId)}`,
        { silent: true }
      )
      const event = data.objects.find((object) => object.id === eventId)
      if (event) {
        return { workspaceId: event.workspaceId }
      } else {
        return 'not there'
      }
    } catch (error) {
      const status = statusOf(error)
      if (status !== undefined && NOT_THERE.includes(status)) {
        return 'not there'
      } else {
        return 'no answer'
      }
    }
  }

  // Start-up may still move to another workspace
  function startUpHasSettled(): boolean {
    return (
      socket.state === 'authenticated' && workspaces.currentWorkspaceId !== null
    )
  }

  function linkToOpen(): EventLink | null {
    if (current.value?.state === 'waiting' && startUpHasSettled()) {
      return current.value
    } else {
      return null
    }
  }

  // The server only names the workspace to its members, so it can be opened
  // before the user's own list of workspaces has it
  watch(linkToOpen, async (link) => {
    if (link !== null && link.workspaceId !== null) {
      if (link.workspaceId !== workspaces.currentWorkspaceId) {
        await workspaces.switchWorkspace(link.workspaceId)
      }
      // Only now does the socket count the workspace as still to sync
      if (link.state === 'waiting') {
        link.state = 'arriving'
      }
    }
  })

  function arrivedLink(): EventLink | null {
    if (
      current.value?.state === 'arriving' &&
      current.value.workspaceId === workspaces.currentWorkspaceId &&
      socket.state === 'authenticated' &&
      socket.hasSynced
    ) {
      return current.value
    } else {
      return null
    }
  }

  // Once its workspace has loaded, the event is there or was made since
  watch(arrivedLink, async (link) => {
    if (link !== null) {
      if (link.workspaceId !== null && !has(link.eventId)) {
        await socket.catchUp(Scope.workspace(link.workspaceId))
      }
      // The user may have opened another link meanwhile
      if (current.value === link) {
        if (link.answered) {
          current.value = null
        } else {
          link.state = 'unanswered'
        }
      }
    }
  })

  // Start-up and losing access move the user out of a workspace that isn't
  // theirs any more; from one that is, they chose to go
  function isStillTheirs(workspaceId: string): boolean {
    return (
      workspaces.isYours(workspaceId) &&
      workspaces.leftAtStartUp !== workspaceId
    )
  }

  // The user picking another workspace goes before the link, and before an
  // event that is open
  watch(
    () => workspaces.currentWorkspaceId,
    (now, before) => {
      const link = current.value
      const event = pool.get('event', openEventId.value ?? '')
      if (before === null || now === null) return

      if (event) {
        if (event.workspaceId !== now) {
          current.value = null
          switchedAwayFrom.value = event.id
        }
      } else if (link !== null && now !== link.workspaceId) {
        if (before === link.workspaceId || isStillTheirs(before)) {
          current.value = null
          switchedAwayFrom.value = link.eventId
        }
      }
    }
  )

  watch(
    () => socket.state,
    (state) => {
      const link = current.value
      if (link !== null) {
        if (state === 'authenticated' && link.state === 'unanswered') {
          open(link.eventId)
        } else if (state === 'disconnected' && link.state !== 'asking') {
          link.state = 'unanswered'
        }
      }
    }
  )

  return {
    open,
    leave,
    isFinding,
    isPending,
    isWaitingForConnection,
    switchedAwayFrom,
  }
})
