import { computed, type ComputedRef } from 'vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import type { PoolTaskList } from '@/types/pool'

// The current workspace's task lists, in no particular order
export function useWorkspaceTaskLists(): ComputedRef<PoolTaskList[]> {
  const pool = useObjectPoolStore()
  const workspaces = useWorkspaceStore()
  return computed(() =>
    pool
      .getAll('taskList')
      .filter((list) => list.workspaceId === workspaces.currentWorkspaceId)
  )
}
