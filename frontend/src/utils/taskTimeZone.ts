import type { useObjectPoolStore } from '@/stores/objectPool'
import type { PoolTaskItem } from '@/types/pool'
import { deviceTimezone } from './timezone'

// The zone a task's due date is read in: that of its own workspace, whichever
// one the user is in
export function taskTimeZone(
  item: Pick<PoolTaskItem, 'taskListId'>,
  pool: ReturnType<typeof useObjectPoolStore>
): string {
  const list = pool.get('taskList', item.taskListId)
  const workspace = list && pool.get('workspace', list.workspaceId)
  return workspace?.timezone ?? deviceTimezone()
}
