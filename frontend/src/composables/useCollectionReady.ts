import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { Scope } from '@/api/scope'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import type { ObjectType } from '@/types/pool'

// Whether the current workspace's collection of `objectType` has arrived,
// or that of one event in the event's own workspace, so a screen can show "loading" instead of "empty"
// (SYNC-G-205)
export function useCollectionReady(
  objectType: ObjectType,
  eventId?: MaybeRefOrGetter<string>
): ComputedRef<boolean> {
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()
  const pool = useObjectPoolStore()
  return computed(() => {
    if (eventId === undefined) {
      const workspaceId = workspaces.currentWorkspaceId
      return (
        // Stryker disable next-line ConditionalExpression: without a workspace there's no complete scope
        workspaceId !== null &&
        socket.isComplete(Scope.workspace(workspaceId), objectType)
      )
    } else {
      const event = pool.get('event', toValue(eventId))
      if (event) {
        const scope = Scope.workspace(event.workspaceId)
        return (
          socket.isComplete(scope, objectType) ||
          socket.isEventComplete(scope, event.id)
        )
      } else {
        return false
      }
    }
  })
}
