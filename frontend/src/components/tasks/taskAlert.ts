// "Remind me", in words. A reminder's offset is a JSCalendar SignedDuration
// from the task's due date ("-PT15M"). From a due time it reads as a length
// of time before or after; from a due day, which has no time, as a day and a
// time of day.

const DURATION =
  /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/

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

// Calendar days count as whole days here: the label is about the wall clock
function offsetInMinutes(offset: string): number {
  const match = DURATION.exec(offset)
  if (!match) {
    return 0
  }
  const [, sign, weeks, days, hours, minutes] = match
  const total =
    (Number(weeks ?? 0) * 7 + Number(days ?? 0)) * MINUTES_PER_DAY +
    Number(hours ?? 0) * 60 +
    Number(minutes ?? 0)
  if (sign === '-') {
    return -total
  } else {
    return total
  }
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
