import { computed, type ComputedRef } from 'vue'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'

// Whether the user is in no workspace at all. Only the server can say so:
// this device's copy may just not hold the one they used last.
export function useNoWorkspace(): ComputedRef<boolean> {
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()
  return computed(
    () => socket.hasSynced && workspaces.currentWorkspaceId === null
  )
}
