import { DateTime } from 'luxon'
import { dueLabel } from './taskDue'

// "Remind me", in words, and when it goes off. A reminder's offset is a JSCalendar SignedDuration
// from the task's due date ("-PT15M"). From a due time it reads as a length
// of time before or after; from a due day, which has no time, as a day and a
// time of day.

const DURATION =
  /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/

const MINUTES_PER_DAY = 24 * 60

export interface AlertChoice {
  offset: string
  label: string
}

const FROM_DUE_TIME = ['PT0S', '-PT15M', '-PT1H', '-P1D']
const FROM_DUE_DAY = ['PT9H', '-PT15H']

export function alertChoices(showWithoutTime: boolean): AlertChoice[] {
  let offsets: string[]
  if (showWithoutTime) {
    offsets = FROM_DUE_DAY
  } else {
    offsets = FROM_DUE_TIME
  }
  return offsets.map((offset) => ({
    offset,
    label: alertLabel(offset, showWithoutTime),
  }))
}

export function alertLabel(offset: string, showWithoutTime: boolean): string {
  const minutes = offsetInMinutes(offset)
  if (showWithoutTime) {
    return fromDueDay(minutes)
  } else {
    return fromDueTime(minutes)
  }
}

// The moment a reminder goes off, as the server reckons it
// (TaskAlerts::Schedule.fire_at): weeks and days are calendar days, hours
// and less are exact, except on a due date without a time, a day rather
// than a moment, where the whole offset is read on the wall clock.
export function alertMoment(
  task: { due: string; showWithoutTime: boolean },
  offset: string,
  timeZone: string
): number {
  const { days, seconds } = parseOffset(offset)
  // Wall-clock arithmetic, on a clock that never changes
  const wallClock = DateTime.fromISO(task.due, { zone: 'utc' }).plus({ days })
  if (task.showWithoutTime) {
    return wallClock
      .plus({ seconds })
      .setZone(timeZone, { keepLocalTime: true })
      .toMillis()
  } else {
    return wallClock
      .setZone(timeZone, { keepLocalTime: true })
      .plus({ seconds })
      .toMillis()
  }
}

// Under "Remind me": when it goes off, in the words the due date uses, or
// that it won't, as the server doesn't send a reminder whose moment passed
export function alertHint(
  task: { due: string; showWithoutTime: boolean },
  offset: string,
  where: { timeZone: string; viewerZone: string; now: number; locale: string }
): string {
  const moment = DateTime.fromMillis(
    alertMoment(task, offset, where.timeZone),
    { zone: where.timeZone, locale: where.locale }
  )
  if (moment.toMillis() > where.now) {
    return goesOff(moment, where)
  } else {
    return "That's already past, so it won't go off"
  }
}

function goesOff(
  moment: DateTime,
  where: { timeZone: string; viewerZone: string; now: number; locale: string }
): string {
  const { text } = dueLabel(
    {
      due: moment.toFormat("yyyy-MM-dd'T'HH:mm:ss"),
      showWithoutTime: false,
      completedAt: null,
    },
    where.timeZone,
    where.now,
    where.locale
  )
  const when = `Goes off ${lowerRelativeDay(text)}`
  if (where.viewerZone === where.timeZone) {
    return when
  } else {
    const yourTime = moment
      .setZone(where.viewerZone)
      .toLocaleString({ hour: '2-digit', minute: '2-digit' })
    return `${when} (${yourTime} your time)`
  }
}

// "Tomorrow" starts the due label; mid-sentence it's "tomorrow"
function lowerRelativeDay(text: string): string {
  const relative = ['Today', 'Tomorrow', 'Yesterday']
  const day = relative.find((word) => text.startsWith(word))
  if (day) {
    return day.toLowerCase() + text.slice(day.length)
  } else {
    return text
  }
}

// Calendar days and exact seconds, each with the offset's sign
function parseOffset(offset: string): { days: number; seconds: number } {
  const match = DURATION.exec(offset)
  if (!match) {
    return { days: 0, seconds: 0 }
  }
  const [, sign, weeks, days, hours, minutes, seconds] = match
  const calendarDays = Number(weeks ?? 0) * 7 + Number(days ?? 0)
  const exactSeconds =
    Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0)
  if (sign === '-') {
    return { days: -calendarDays, seconds: -exactSeconds }
  } else {
    return { days: calendarDays, seconds: exactSeconds }
  }
}

// Calendar days count as whole days here: the label is about the wall clock
function offsetInMinutes(offset: string): number {
  const { days, seconds } = parseOffset(offset)
  return days * MINUTES_PER_DAY + Math.trunc(seconds / 60)
}

function fromDueTime(minutes: number): string {
  if (minutes === 0) {
    return 'At the due time'
  }
  const length = Math.abs(minutes)
  const days = Math.floor(length / MINUTES_PER_DAY)
  const hours = Math.floor((length % MINUTES_PER_DAY) / 60)
  const rest = length % 60
  const parts = [
    counted(days, 'day'),
    counted(hours, 'hour'),
    counted(rest, 'minute'),
  ].filter((part) => part !== '')

  let direction: string
  if (minutes < 0) {
    direction = 'before'
  } else {
    direction = 'after'
  }
  return `${parts.join(' ')} ${direction}`
}

function fromDueDay(minutes: number): string {
  const dayShift = Math.floor(minutes / MINUTES_PER_DAY)
  const minuteOfDay = minutes - dayShift * MINUTES_PER_DAY
  const hour = String(Math.floor(minuteOfDay / 60)).padStart(2, '0')
  const minute = String(minuteOfDay % 60).padStart(2, '0')
  return `${dayName(dayShift)}, ${hour}:${minute}`
}

function dayName(shift: number): string {
  if (shift === 0) {
    return 'On the day'
  } else if (shift === -1) {
    return 'The day before'
  } else if (shift === 1) {
    return 'The day after'
  } else if (shift < 0) {
    return `${-shift} days before`
  } else {
    return `${shift} days after`
  }
}

function counted(amount: number, unit: string): string {
  if (amount === 0) {
    return ''
  } else if (amount === 1) {
    return `1 ${unit}`
  } else {
    return `${amount} ${unit}s`
  }
}
