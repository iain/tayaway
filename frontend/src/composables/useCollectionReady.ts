import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import type { ObjectType } from '@/types/pool'

// Whether the current workspace's collection of `objectType` has arrived,
// or that of one event, so a screen can show "loading" instead of "empty"
// (SYNC-G-205)
export function useCollectionReady(
  objectType: ObjectType,
  eventId?: MaybeRefOrGetter<string>
): ComputedRef<boolean> {
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()
  return computed(() => {
    const scope = `workspace:${workspaces.currentWorkspaceId}`
    if (eventId === undefined) {
      return socket.isComplete(scope, objectType)
    } else {
      return (
        socket.isComplete(scope, objectType) ||
        socket.isEventComplete(scope, toValue(eventId))
      )
    }
  })
}
