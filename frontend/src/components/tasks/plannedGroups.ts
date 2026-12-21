import { DateTime } from 'luxon'
import { dueLabel } from './taskDue'
import type { PoolTaskItem } from '@/types/pool'

export type PlannedGroupKey =
  'overdue' | 'today' | 'tomorrow' | 'week' | 'later'

export interface PlannedGroup {
  key: PlannedGroupKey
  items: PoolTaskItem[]
}

const ORDER: PlannedGroupKey[] = [
  'overdue',
  'today',
  'tomorrow',
  'week',
  'later',
]

export interface PlannedOptions {
  /** Tasks just ticked off, which stay where they were for a moment */
  held?: ReadonlySet<string>
  /** The lists' ids in the order they're shown */
  listOrder?: readonly string[]
}

// What's due, and when: open tasks with a due date, by the day they're due
// in the workspace's zone. Groups with nothing in them are left out.
export function plannedGroups(
  items: PoolTaskItem[],
  timeZone: string,
  now: number,
  { held = new Set(), listOrder = [] }: PlannedOptions = {}
): PlannedGroup[] {
  const byGroup = new Map<PlannedGroupKey, PoolTaskItem[]>()
  for (const item of items) {
    const open = !item.completedAt || held.has(item.id)
    if (item.due && open) {
      const key = groupOf({ ...item, due: item.due }, timeZone, now)
      byGroup.set(key, [...(byGroup.get(key) ?? []), item])
    }
  }
  const listRank = new Map(listOrder.map((id, rank) => [id, rank]))
  return ORDER.filter((key) => byGroup.has(key)).map((key) => ({
    key,
    items: byGroup.get(key)!.sort(byWhenDue(listRank)),
  }))
}

// What a row says of its due date that its group doesn't already: the
// time today and tomorrow, the weekday this week, the date later on, and
// the whole of it when overdue
export function plannedDueText(
  item: PoolTaskItem,
  group: PlannedGroupKey,
  timeZone: string,
  locale: string,
  now: number
): string | null {
  if (!item.due) return null
  const task = { ...item, due: item.due }
  const due = DateTime.fromISO(item.due, { zone: timeZone, locale })
  if (group === 'overdue') {
    return dueLabel(task, timeZone, now, locale).text
  } else if (group === 'week') {
    return withTime(due.toLocaleString({ weekday: 'long' }), item, due)
  } else if (group === 'later') {
    const date = dueLabel(
      { ...task, showWithoutTime: true },
      timeZone,
      now,
      locale
    )
    return withTime(date.text, item, due)
  } else if (item.showWithoutTime) {
    return null
  } else {
    return due.toLocaleString(DateTime.TIME_SIMPLE)
  }
}

function withTime(day: string, item: PoolTaskItem, due: DateTime): string {
  if (item.showWithoutTime) {
    return day
  } else {
    return `${day}, ${due.toLocaleString(DateTime.TIME_SIMPLE)}`
  }
}

function groupOf(
  item: PoolTaskItem & { due: string },
  timeZone: string,
  now: number
): PlannedGroupKey {
  const due = DateTime.fromISO(item.due, { zone: timeZone })
  const today = DateTime.fromMillis(now, { zone: timeZone }).startOf('day')
  const days = Math.round(due.startOf('day').diff(today, 'days').days)
  // Where it was while open, for one just ticked off
  const asOpen = { ...item, completedAt: null }
  if (dueLabel(asOpen, timeZone, now, 'en').overdue) {
    return 'overdue'
  } else if (days === 0) {
    return 'today'
  } else if (days === 1) {
    return 'tomorrow'
  } else if (days < 7) {
    return 'week'
  } else {
    return 'later'
  }
}

// By day, a day's tasks without a time first, then by time. Tasks due at
// once go in the order of their lists, and within a list in its order: a
// place in a list means nothing beside a place in another.
function byWhenDue(listRank: Map<string, number>) {
  const rankOf = (item: PoolTaskItem) =>
    listRank.get(item.taskListId) ?? listRank.size
  return (a: PoolTaskItem, b: PoolTaskItem): number => {
    const dayA = a.due!.slice(0, 10)
    const dayB = b.due!.slice(0, 10)
    if (dayA !== dayB) {
      return dayA.localeCompare(dayB)
    } else if (a.showWithoutTime !== b.showWithoutTime) {
      return (
        Number(a.showWithoutTime === false) -
        Number(b.showWithoutTime === false)
      )
    } else if (a.due !== b.due) {
      return a.due!.localeCompare(b.due!)
    } else if (rankOf(a) !== rankOf(b)) {
      return rankOf(a) - rankOf(b)
    } else {
      return a.position - b.position
    }
  }
}
