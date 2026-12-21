import { DateTime } from 'luxon'
import type { PoolTaskItem } from '@/types/pool'

type Due = Pick<PoolTaskItem, 'completedAt' | 'showWithoutTime'> & {
  due: string
}

// What a task's row says about its due date. `due` is a JSCalendar
// LocalDateTime ("2027-01-15T09:30:00"): a wall-clock time read in the
// workspace's zone, so "today" is the workspace's today, wherever the
// phone is.
export function dueLabel(
  task: Due,
  timeZone: string,
  now: number,
  locale: string
): { text: string; overdue: boolean } {
  const due = DateTime.fromISO(task.due, { zone: timeZone, locale })
  const today = DateTime.fromMillis(now, { zone: timeZone }).startOf('day')
  const days = Math.round(due.startOf('day').diff(today, 'days').days)

  let text = dayName(due, days, today.year)
  if (!task.showWithoutTime) {
    text = `${text}, ${due.toLocaleString(DateTime.TIME_SIMPLE)}`
  }

  let overdue: boolean
  if (task.completedAt) {
    overdue = false
  } else if (task.showWithoutTime) {
    overdue = days < 0
  } else {
    overdue = due.toMillis() < now
  }

  return { text, overdue }
}

// The due date's full picture, for its tooltip: the workspace zone it is
// read in, and the same moment where the viewer is, when that differs.
export function dueTooltip(
  task: Pick<Due, 'due' | 'showWithoutTime'>,
  timeZone: string,
  viewerZone: string,
  locale: string
): string {
  if (task.showWithoutTime) {
    return `All day · ${timeZone}`
  }

  const due = DateTime.fromISO(task.due, { zone: timeZone, locale })
  const inWorkspace = `${due.toLocaleString(DateTime.TIME_SIMPLE)} ${due.toFormat('ZZZZ')} (${timeZone})`
  if (viewerZone === timeZone) {
    return inWorkspace
  }

  return `${inWorkspace} · ${yourTime(due, viewerZone)} your time`
}

// A moment where the viewer is, with their day when it isn't the same one
export function yourTime(moment: DateTime, viewerZone: string): string {
  const there = moment.setZone(viewerZone)
  const time = there.toLocaleString(DateTime.TIME_SIMPLE)
  if (there.toISODate() === moment.toISODate()) {
    return time
  } else {
    const day = there.toLocaleString({
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    })
    return `${day}, ${time}`
  }
}

function dayName(due: DateTime, days: number, thisYear: number): string {
  if (days === 0) {
    return 'Today'
  } else if (days === 1) {
    return 'Tomorrow'
  } else if (days === -1) {
    return 'Yesterday'
  } else if (days > 1 && days < 7) {
    return due.toLocaleString({ weekday: 'long' })
  } else if (due.year === thisYear) {
    return due.toLocaleString({
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    })
  } else {
    return due.toLocaleString({
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
  }
}
