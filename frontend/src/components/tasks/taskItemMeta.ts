import type { useObjectPoolStore } from '@/stores/objectPool'
import { getMemberName } from '@/utils/member'
import { formatDateTime } from '@/utils/date'
import type { PoolTaskItem } from '@/types/pool'

type Pool = ReturnType<typeof useObjectPoolStore>

// Who added an item and when, plus who checked it off and when.
// The server assigns the times; until it has, the phone's guess isn't shown
// as final (SYNC-G-406).
export function taskItemMeta(
  item: PoolTaskItem,
  pool: Pool,
  locale: string
): string[] {
  const lines = [`Added by ${getMemberName(item.userId, pool)}`]
  if (pool.isTemp(item.id)) {
    lines.push('Added just now, not saved yet')
  } else {
    lines.push(`Added ${formatDateTime(item.createdAt, locale)}`)
  }
  // Differs from the server's copy only while the toggle isn't saved
  const server = pool.getServer('taskItem', item.id)
  const completionPending =
    server !== undefined && server.completedAt !== item.completedAt
  if (item.completedAt && completionPending) {
    lines.push('Completed just now, not saved yet')
  } else if (item.completedAt && item.completedByUserId) {
    const name = getMemberName(item.completedByUserId, pool)
    lines.push(
      `Completed by ${name}, ${formatDateTime(item.completedAt, locale)}`
    )
  } else if (item.completedAt) {
    lines.push(`Completed ${formatDateTime(item.completedAt, locale)}`)
  }
  return lines
}
