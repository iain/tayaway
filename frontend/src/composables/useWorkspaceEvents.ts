import { computed, type ComputedRef } from 'vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import type { PoolEvent } from '@/types/pool'

// The current workspace's events. The pool can hold other workspaces' too,
// so anything about "the events" starts here rather than from the pool.
export function useWorkspaceEvents(): ComputedRef<PoolEvent[]> {
  const pool = useObjectPoolStore()
  const workspaces = useWorkspaceStore()
  return computed(() =>
    pool
      .getAll('event')
      .filter((event) => event.workspaceId === workspaces.currentWorkspaceId)
  )
}
