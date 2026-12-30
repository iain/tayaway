import type { useObjectPoolStore } from '@/stores/objectPool'
import { getMemberName } from '@/utils/member'
import { formatDateTime } from '@/utils/date'
import type { PoolMember, PoolTaskItem } from '@/types/pool'

type Pool = ReturnType<typeof useObjectPoolStore>

// Who added an item and when, plus who checked it off and when.
// The server assigns the times; until it has, the phone's guess isn't shown
// as final (SYNC-G-406).
export function taskItemMeta(
  item: PoolTaskItem,
  pool: Pool,
  locale: string
): string[] {
  const adder = getMemberName(item.userId, pool)
  const lines: string[] = []
  if (pool.isTemp(item.id)) {
    lines.push(`Added by ${adder} just now, not saved yet`)
  } else {
    lines.push(`Added by ${adder}, ${formatDateTime(item.createdAt, locale)}`)
  }
  // Differs from the server's copy only while the toggle isn't saved
  const server = pool.getServer('taskItem', item.id)
  const completionPending =
    server !== undefined && server.completedAt !== item.completedAt
  const completedBy = completer(item, pool)
  if (item.completedAt && completionPending) {
    lines.push('Completed just now, not saved yet')
  } else if (item.completedAt && completedBy) {
    const name = completedBy.name ?? completedBy.email
    lines.push(
      `Completed by ${name}, ${formatDateTime(item.completedAt, locale)}`
    )
  } else if (item.completedAt) {
    lines.push(`Completed ${formatDateTime(item.completedAt, locale)}`)
  }
  return lines
}

// Who checked it off, while they're still a member of the task's workspace:
// for someone who left, "Completed by Unknown" says less than nothing
function completer(item: PoolTaskItem, pool: Pool): PoolMember | undefined {
  const list = pool.get('taskList', item.taskListId)
  return pool
    .getAll('member')
    .find(
      (member) =>
        member.userId === item.completedByUserId &&
        member.workspaceId === list?.workspaceId
    )
}
