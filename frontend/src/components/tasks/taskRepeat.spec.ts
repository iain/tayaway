import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { RecurrenceRule, RepeatFrom } from '@/types/pool'
import {
  choiceFor,
  customFrom,
  customRule,
  nextDue,
  presetRule,
  repeatChoices,
  repeatSummary,
} from './taskRepeat'

interface RecurrenceCase {
  name: string
  due: string
  rule: RecurrenceRule
  repeatFrom: RepeatFrom
  completedOn: string
  today: string
  next: string
}

// Shared with the backend's TaskLists::Recurrence, so both agree on when a
// repeating task comes back
const { cases } = JSON.parse(
  readFileSync(
    `${process.cwd()}/../backend/spec/fixtures/task_recurrence.json`,
    'utf8'
  )
) as { cases: RecurrenceCase[] }

describe('nextDue', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(
      nextDue({
        due: c.due,
        rule: c.rule,
        repeatFrom: c.repeatFrom,
        completedOn: c.completedOn,
        today: c.today,
      })
    ).toBe(c.next)
  })
})

// 2027-01-12 is a Tuesday
const TUESDAY = '2027-01-12'

describe('repeatChoices', () => {
  it('offers presets named after the due date', () => {
    expect(repeatChoices(TUESDAY, 'en-GB')).toEqual([
      { value: 'never', label: 'Never' },
      { value: 'daily', label: 'Daily' },
      { value: 'weekdays', label: 'Weekdays' },
      { value: 'weekly', label: 'Weekly on Tuesday' },
      { value: 'monthly', label: 'Monthly on the 12th' },
      { value: 'yearly', label: 'Yearly on 12 January' },
      { value: 'custom', label: 'Custom…' },
    ])
  })

  it('names the ordinal of the month day', () => {
    const labels = [
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-11',
      '2027-01-22',
      '2027-01-31',
    ].map((date) => repeatChoices(date, 'en-GB')[4]!.label)
    expect(labels).toEqual([
      'Monthly on the 1st',
      'Monthly on the 2nd',
      'Monthly on the 3rd',
      'Monthly on the 11th',
      'Monthly on the 22nd',
      'Monthly on the 31st',
    ])
  })
})

describe('presetRule', () => {
  it('makes no rule for never', () => {
    expect(presetRule('never', TUESDAY)).toBeNull()
  })

  it('makes a rule naming the due date’s day', () => {
    expect(presetRule('daily', TUESDAY)).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'daily',
    })
    expect(presetRule('weekdays', TUESDAY)).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      byDay: ['mo', 'tu', 'we', 'th', 'fr'].map((day) => ({
        '@type': 'NDay',
        day,
      })),
    })
    expect(presetRule('weekly', TUESDAY)).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      byDay: [{ '@type': 'NDay', day: 'tu' }],
    })
    expect(presetRule('monthly', TUESDAY)).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'monthly',
      byMonthDay: [12],
      skip: 'backward',
    })
    expect(presetRule('yearly', TUESDAY)).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'yearly',
      byMonth: ['1'],
      byMonthDay: [12],
      skip: 'backward',
    })
  })
})

describe('choiceFor', () => {
  it('is never without a rule', () => {
    expect(choiceFor(null, null, TUESDAY)).toBe('never')
  })

  it('finds the preset that makes the rule', () => {
    for (const choice of [
      'daily',
      'weekdays',
      'weekly',
      'monthly',
      'yearly',
    ] as const) {
      expect(choiceFor([presetRule(choice, TUESDAY)!], 'due', TUESDAY)).toBe(
        choice
      )
    }
  })

  it('finds the preset for a rule back from the database, its keys reordered', () => {
    const stored = JSON.parse(
      '[{"@type": "RecurrenceRule", "byDay": [{"day": "tu", "@type": "NDay"}], "frequency": "weekly"}]'
    ) as RecurrenceRule[]

    expect(choiceFor(stored, 'due', TUESDAY)).toBe('weekly')
  })

  it('reads an interval of 1 as the default', () => {
    expect(
      choiceFor(
        [{ '@type': 'RecurrenceRule', frequency: 'daily', interval: 1 }],
        'due',
        TUESDAY
      )
    ).toBe('daily')
  })

  it('is custom for any other rule', () => {
    const everyOtherDay = {
      '@type': 'RecurrenceRule',
      frequency: 'daily',
      interval: 2,
    } as const
    expect(choiceFor([everyOtherDay], 'due', TUESDAY)).toBe('custom')
    expect(
      choiceFor([presetRule('weekly', '2027-01-13')!], 'due', TUESDAY)
    ).toBe('custom')
    expect(
      choiceFor(
        [{ '@type': 'RecurrenceRule', frequency: 'daily' }],
        'completion',
        TUESDAY
      )
    ).toBe('custom')
  })
})

describe('custom repeats', () => {
  it('names the chosen weekdays, from the due date', () => {
    expect(
      customRule(
        {
          interval: 2,
          frequency: 'weekly',
          weekdays: ['th', 'mo'],
          repeatFrom: 'due',
        },
        TUESDAY
      )
    ).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      interval: 2,
      byDay: [
        { '@type': 'NDay', day: 'mo' },
        { '@type': 'NDay', day: 'th' },
      ],
    })
  })

  it('falls back to the due date’s weekday when none is chosen', () => {
    expect(
      customRule(
        { interval: 1, frequency: 'weekly', weekdays: [], repeatFrom: 'due' },
        TUESDAY
      )
    ).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      byDay: [{ '@type': 'NDay', day: 'tu' }],
    })
  })

  it('names the due date’s day in months and years', () => {
    expect(
      customRule(
        { interval: 3, frequency: 'monthly', weekdays: [], repeatFrom: 'due' },
        TUESDAY
      )
    ).toEqual({
      '@type': 'RecurrenceRule',
      frequency: 'monthly',
      interval: 3,
      byMonthDay: [12],
      skip: 'backward',
    })
  })

  it('counts only the interval from completion', () => {
    expect(
      customRule(
        {
          interval: 2,
          frequency: 'weekly',
          weekdays: ['mo'],
          repeatFrom: 'completion',
        },
        TUESDAY
      )
    ).toEqual({ '@type': 'RecurrenceRule', frequency: 'weekly', interval: 2 })
  })

  it('reads a rule back into the form', () => {
    const rule = customRule(
      {
        interval: 2,
        frequency: 'weekly',
        weekdays: ['mo', 'th'],
        repeatFrom: 'due',
      },
      TUESDAY
    )
    expect(customFrom([rule], 'due', TUESDAY)).toEqual({
      interval: 2,
      frequency: 'weekly',
      weekdays: ['mo', 'th'],
      repeatFrom: 'due',
    })
  })

  it('starts a new form weekly on the due date’s day', () => {
    expect(customFrom(null, null, TUESDAY)).toEqual({
      interval: 1,
      frequency: 'weekly',
      weekdays: ['tu'],
      repeatFrom: 'due',
    })
  })
})

describe('repeatSummary', () => {
  it('says how often the task repeats', () => {
    expect(
      repeatSummary({ '@type': 'RecurrenceRule', frequency: 'daily' }, 'due')
    ).toBe('Repeats daily')
    expect(
      repeatSummary(
        { '@type': 'RecurrenceRule', frequency: 'weekly', interval: 2 },
        'due'
      )
    ).toBe('Repeats every 2 weeks')
    expect(
      repeatSummary(
        { '@type': 'RecurrenceRule', frequency: 'monthly', interval: 1 },
        'completion'
      )
    ).toBe('Repeats monthly, counting from when it’s done')
  })
})
