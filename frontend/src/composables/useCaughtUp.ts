import { computed, type ComputedRef } from 'vue'
import { Scope } from '@/api/scope'
import { useWebSocketStore } from '@/stores/websocket'
import { useWorkspaceStore } from '@/stores/workspace'

// Whether the workspace now showing has caught up with the server since
// connecting. Until then the pool may hold only the device's cache, which
// can't tell an object that's gone from one it hasn't heard of yet.
export function useCaughtUp(): ComputedRef<boolean> {
  const socket = useWebSocketStore()
  const workspaces = useWorkspaceStore()
  return computed(() => {
    const workspaceId = workspaces.currentWorkspaceId
    if (workspaceId) {
      return socket.caughtUpScopes.includes(Scope.workspace(workspaceId))
    } else {
      return false
    }
  })
}
