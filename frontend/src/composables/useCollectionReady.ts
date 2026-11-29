import { computed, type ComputedRef } from 'vue'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'
import type { ObjectType } from '@/types/pool'

// Whether the current workspace's collection of `objectType` has arrived,
// so a screen can show "loading" instead of "empty" (SYNC-G-205)
export function useCollectionReady(
  objectType: ObjectType
): ComputedRef<boolean> {
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()
  return computed(() => {
    const id = workspaces.currentWorkspaceId
    return id !== null && socket.isComplete(`workspace:${id}`, objectType)
  })
}
