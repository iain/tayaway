import { DateTime } from 'luxon'
import type {
  Frequency,
  RecurrenceRule,
  RepeatFrom,
  Weekday,
} from '@/types/pool'

// When a repeating task comes back, the twin of the backend's
// TaskLists::Recurrence (both check backend/spec/fixtures/
// task_recurrence.json). From the due date, missed occurrences are skipped:
// the next one is the first after the old due date that isn't before today.
// From completion, it is the interval after the day it was done. Either
// keeps the time of day. Dates are civil dates in the workspace's time zone.

export const WEEKDAYS: Weekday[] = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']

export function nextDue({
  due,
  rule,
  repeatFrom,
  completedOn,
  today,
}: {
  due: string
  rule: RecurrenceRule
  repeatFrom: RepeatFrom
  completedOn: string
  today: string
}): string {
  const timeOfDay = due.slice(10)
  let next: DateTime
  if (repeatFrom === 'completion') {
    const done = civilDate(completedOn)
    next = after(done, rule.frequency, intervalOf(rule), done.day)
  } else {
    next = firstFrom(civilDate(due.slice(0, 10)), rule, civilDate(today))
  }
  return `${next.toISODate()}${timeOfDay}`
}

// Plain dates, kept in UTC so no daylight saving change moves them
function civilDate(isoDate: string): DateTime {
  return DateTime.fromISO(isoDate, { zone: 'utc' })
}

function intervalOf(rule: RecurrenceRule): number {
  return rule.interval ?? 1
}

function firstFrom(
  date: DateTime,
  rule: RecurrenceRule,
  today: DateTime
): DateTime {
  let candidate = following(date, rule)
  while (candidate < today) {
    candidate = following(candidate, rule)
  }
  return candidate
}

// The occurrence after `date` in the series the rule describes
function following(date: DateTime, rule: RecurrenceRule): DateTime {
  const every = intervalOf(rule)
  if (rule.frequency === 'daily') {
    return date.plus({ days: every })
  } else if (rule.frequency === 'weekly') {
    return followingWeekly(date, weekdaysOf(rule), every)
  } else if (rule.frequency === 'monthly') {
    return followingMonthly(date, rule.byMonthDay![0]!, every)
  } else {
    const month = Number(rule.byMonth![0])
    return followingYearly(date, month, rule.byMonthDay![0]!, every)
  }
}

// Weeks start on Monday, the standard's default. Luxon numbers Monday 1.
function followingWeekly(
  date: DateTime,
  days: number[],
  every: number
): DateTime {
  const laterThisWeek = days
    .filter((day) => day > date.weekday)
    .sort((a, b) => a - b)[0]
  if (laterThisWeek !== undefined) {
    return date.plus({ days: laterThisWeek - date.weekday })
  } else {
    const monday = date.minus({ days: date.weekday - 1 }).plus({
      weeks: every,
    })
    return monday.plus({ days: Math.min(...days) - 1 })
  }
}

function followingMonthly(
  date: DateTime,
  day: number,
  every: number
): DateTime {
  const thisMonth = onDay(date.year, date.month, day)
  if (thisMonth > date) {
    return thisMonth
  } else {
    const later = date.plus({ months: every })
    return onDay(later.year, later.month, day)
  }
}

function followingYearly(
  date: DateTime,
  month: number,
  day: number,
  every: number
): DateTime {
  const thisYear = onDay(date.year, month, day)
  if (thisYear > date) {
    return thisYear
  } else {
    return onDay(date.year + every, month, day)
  }
}

// From completion: the interval after the day it was done
function after(
  date: DateTime,
  frequency: Frequency,
  every: number,
  day: number
): DateTime {
  if (frequency === 'daily') {
    return date.plus({ days: every })
  } else if (frequency === 'weekly') {
    return date.plus({ weeks: every })
  } else if (frequency === 'monthly') {
    const later = date.plus({ months: every })
    return onDay(later.year, later.month, day)
  } else {
    return onDay(date.year + every, date.month, day)
  }
}

// A day the month lacks falls back to its last (JSCalendar skip: backward)
function onDay(year: number, month: number, day: number): DateTime {
  const first = DateTime.utc(year, month, 1)
  return first.set({ day: Math.min(day, first.daysInMonth!) })
}

function weekdaysOf(rule: RecurrenceRule): number[] {
  return (rule.byDay ?? []).map((nday) => WEEKDAYS.indexOf(nday.day) + 1)
}

export type RepeatChoice =
  'never' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | 'custom'

type Preset = Exclude<RepeatChoice, 'never' | 'custom'>

const PRESETS: Preset[] = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly']

// The form behind "Custom…"
export interface CustomRepeat {
  interval: number
  frequency: Frequency
  // Only for weeks counted from the due date
  weekdays: Weekday[]
  repeatFrom: RepeatFrom
}

// The presets, named after the due date they'd repeat from
export function repeatChoices(
  dueDate: string,
  locale: string,
  day: number = civilDate(dueDate).day
): { value: RepeatChoice; label: string }[] {
  const date = civilDate(dueDate).setLocale(locale)
  // In a leap year, so 29 February can be named
  const dayAndMonth = DateTime.utc(2028, date.month, day)
    .setLocale(locale)
    .toLocaleString({ day: 'numeric', month: 'long' })
  return [
    { value: 'never', label: 'Never' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekdays', label: 'Weekdays' },
    { value: 'weekly', label: `Weekly on ${date.toFormat('cccc')}` },
    { value: 'monthly', label: `Monthly on the ${ordinal(day)}` },
    { value: 'yearly', label: `Yearly on ${dayAndMonth}` },
    { value: 'custom', label: 'Custom…' },
  ]
}

export function presetRule(
  choice: RepeatChoice,
  dueDate: string,
  day: number = civilDate(dueDate).day
): RecurrenceRule | null {
  if (choice === 'never' || choice === 'custom') {
    return null
  } else if (choice === 'daily') {
    return { '@type': 'RecurrenceRule', frequency: 'daily' }
  } else if (choice === 'weekdays') {
    return {
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      byDay: nDays(['mo', 'tu', 'we', 'th', 'fr']),
    }
  } else {
    return ruleFrom(choice, 1, [], dueDate, day)
  }
}

// Which choice shows a task's repeat; a rule no preset makes for this due
// date is a custom one
export function choiceFor(
  rules: RecurrenceRule[] | null,
  repeatFrom: RepeatFrom | null,
  dueDate: string
): RepeatChoice {
  const rule = rules?.[0]
  if (!rule) {
    return 'never'
  } else if (repeatFrom === 'due') {
    const day = seriesDay(rules, dueDate)
    const preset = PRESETS.find((choice) =>
      sameRule(presetRule(choice, dueDate, day), rule)
    )
    return preset ?? 'custom'
  } else {
    return 'custom'
  }
}

export function customRule(
  custom: CustomRepeat,
  dueDate: string,
  day: number = civilDate(dueDate).day
): RecurrenceRule {
  if (custom.repeatFrom === 'completion') {
    return withInterval(
      { '@type': 'RecurrenceRule', frequency: custom.frequency },
      custom.interval
    )
  } else {
    return ruleFrom(
      custom.frequency,
      custom.interval,
      custom.weekdays,
      dueDate,
      day
    )
  }
}

// The custom form for a task's repeat, or a fresh one for the due date
export function customFrom(
  rules: RecurrenceRule[] | null,
  repeatFrom: RepeatFrom | null,
  dueDate: string
): CustomRepeat {
  const rule = rules?.[0]
  if (rule) {
    return {
      interval: intervalOf(rule),
      frequency: rule.frequency,
      weekdays: (rule.byDay ?? []).map((nday) => nday.day),
      repeatFrom: repeatFrom ?? 'due',
    }
  } else {
    return {
      interval: 1,
      frequency: 'weekly',
      weekdays: [weekdayOf(dueDate)],
      repeatFrom: 'due',
    }
  }
}

const ADVERBS: Record<Frequency, string> = {
  daily: 'daily',
  weekly: 'weekly',
  monthly: 'monthly',
  yearly: 'yearly',
}

const UNITS: Record<Frequency, string> = {
  daily: 'days',
  weekly: 'weeks',
  monthly: 'months',
  yearly: 'years',
}

export function repeatSummary(
  rule: RecurrenceRule,
  repeatFrom: RepeatFrom | null
): string {
  const every = intervalOf(rule)
  let often: string
  if (every === 1) {
    often = ADVERBS[rule.frequency]
  } else {
    often = `every ${every} ${UNITS[rule.frequency]}`
  }
  if (repeatFrom === 'completion') {
    return `Repeats ${often}, counting from when it’s done`
  } else {
    return `Repeats ${often}`
  }
}

// The day of the month a task's series is on: the rule's own when the due
// date is where that day fell back to (the 31st on 28 February), otherwise
// the due date's, as a moved date takes the series with it
export function seriesDay(
  rules: RecurrenceRule[] | null,
  dueDate: string
): number {
  const date = civilDate(dueDate)
  const rule = rules?.[0]
  const ruleDay = rule?.byMonthDay?.[0]
  const sameMonth =
    rule?.frequency === 'monthly' ||
    (rule?.frequency === 'yearly' && Number(rule.byMonth?.[0]) === date.month)
  if (
    ruleDay &&
    sameMonth &&
    onDay(date.year, date.month, ruleDay).equals(date)
  ) {
    return ruleDay
  } else {
    return date.day
  }
}

// A custom repeat's single weekday moves with the date, as presets do;
// days the user picked themselves stay
export function followDate(
  custom: CustomRepeat,
  oldDate: string,
  newDate: string
): CustomRepeat {
  const onOldDay =
    custom.weekdays.length === 1 && custom.weekdays[0] === weekdayOf(oldDate)
  if (onOldDay) {
    return { ...custom, weekdays: [weekdayOf(newDate)] }
  } else {
    return custom
  }
}

// A rule from the due date names its own day: the chosen weekdays (or the
// due date's), the series' day of the month, or its day of the year
function ruleFrom(
  frequency: Frequency,
  interval: number,
  weekdays: Weekday[],
  dueDate: string,
  day: number
): RecurrenceRule {
  const date = civilDate(dueDate)
  const rule: RecurrenceRule = { '@type': 'RecurrenceRule', frequency }
  if (frequency === 'weekly') {
    let days = weekdays
    if (days.length === 0) {
      days = [weekdayOf(dueDate)]
    }
    rule.byDay = nDays(WEEKDAYS.filter((day) => days.includes(day)))
  } else if (frequency === 'monthly') {
    rule.byMonthDay = [day]
    rule.skip = 'backward'
  } else if (frequency === 'yearly') {
    rule.byMonth = [String(date.month)]
    rule.byMonthDay = [day]
    rule.skip = 'backward'
  }
  return withInterval(rule, interval)
}

// JSCalendar's default interval is 1, so a rule leaves it out
function withInterval(rule: RecurrenceRule, interval: number): RecurrenceRule {
  if (interval === 1) {
    return rule
  } else {
    return { ...rule, interval }
  }
}

function nDays(days: Weekday[]): RecurrenceRule['byDay'] {
  return days.map((day) => ({ '@type': 'NDay', day }))
}

function weekdayOf(isoDate: string): Weekday {
  return WEEKDAYS[civilDate(isoDate).weekday - 1]!
}

export function sameRule(
  a: RecurrenceRule | null | undefined,
  b: RecurrenceRule | null | undefined
): boolean {
  return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b))
}

// The default interval left out and keys sorted at every level (the
// database returns them in its own order), so rules compare by meaning
function normalized(rule: RecurrenceRule | null | undefined): unknown {
  if (!rule) {
    return null
  } else {
    const { interval, ...rest } = rule
    return sortedKeys(withInterval(rest, interval ?? 1))
  }
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortedKeys)
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    return entries.map(([key, inner]) => [key, sortedKeys(inner)])
  } else {
    return value
  }
}

function ordinal(day: number): string {
  const lastTwo = day % 100
  if (lastTwo >= 11 && lastTwo <= 13) {
    return `${day}th`
  } else if (day % 10 === 1) {
    return `${day}st`
  } else if (day % 10 === 2) {
    return `${day}nd`
  } else if (day % 10 === 3) {
    return `${day}rd`
  } else {
    return `${day}th`
  }
}
