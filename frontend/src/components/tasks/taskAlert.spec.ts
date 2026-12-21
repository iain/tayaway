import { describe, expect, it } from 'vitest'
import { DateTime, Settings } from 'luxon'
import { alertChoices, alertHint, alertLabel, alertMoment } from './taskAlert'
import { dueLabel } from './taskDue'

describe('alertLabel', () => {
  it('names an offset from a due time', () => {
    expect(alertLabel('PT0S', false)).toBe('At the due time')
    expect(alertLabel('-PT15M', false)).toBe('15 minutes before')
    expect(alertLabel('-PT1H', false)).toBe('1 hour before')
    expect(alertLabel('-PT1H30M', false)).toBe('1 hour 30 minutes before')
    expect(alertLabel('-P1D', false)).toBe('1 day before')
    expect(alertLabel('-P1W', false)).toBe('7 days before')
    expect(alertLabel('PT10M', false)).toBe('10 minutes after')
  })

  it('names an offset from a due day as a day and a time of day', () => {
    expect(alertLabel('PT9H', true, 'en-GB')).toBe('On the day, 09:00')
    expect(alertLabel('-PT15H', true, 'en-GB')).toBe('The day before, 09:00')
    expect(alertLabel('-P1DT15H', true, 'en-GB')).toBe('2 days before, 09:00')
    expect(alertLabel('PT0S', true, 'en-GB')).toBe('On the day, 00:00')
    expect(alertLabel('P1DT8H30M', true, 'en-GB')).toBe('The day after, 08:30')
  })

  it('names a time of day that the clocks skip today as it is', () => {
    const zone = Settings.defaultZone
    const now = Settings.now
    Settings.defaultZone = 'Europe/Amsterdam'
    // The clocks go from 02:00 to 03:00 that day
    Settings.now = () => Date.parse('2027-03-28T12:00:00Z')
    try {
      expect(alertLabel('PT2H30M', true, 'en-GB')).toBe('On the day, 02:30')
    } finally {
      Settings.defaultZone = zone
      Settings.now = now
    }
  })

  it('writes the time of day on the clock the locale uses', () => {
    expect(alertLabel('-PT15H', true, 'en-US')).toBe('The day before, 9:00 AM')
  })
})

describe('alertChoices', () => {
  it('offers offsets from the due time when it has one', () => {
    expect(alertChoices(false).map((c) => c.label)).toEqual([
      'At the due time',
      '15 minutes before',
      '1 hour before',
      '1 day before',
    ])
  })

  it('offers times of day when the due date has no time', () => {
    expect(alertChoices(true, 'en-GB')).toEqual([
      { offset: 'PT9H', label: 'On the day, 09:00' },
      { offset: '-PT15H', label: 'The day before, 09:00' },
    ])
  })
})

// The same cases as TaskAlerts::Schedule.fire_at's spec on the server, so
// the two stay one rule
describe('alertMoment', () => {
  const ZONE = 'Europe/Amsterdam'

  function amsterdam(wallClock: string): number {
    return DateTime.fromISO(wallClock, { zone: ZONE }).toMillis()
  }

  function moment(due: string, offset: string, showWithoutTime = false) {
    return alertMoment({ due, showWithoutTime }, offset, ZONE)
  }

  it('is the due time moved by the offset, read in the workspace zone', () => {
    expect(moment('2027-01-15T09:30:00', '-PT15M')).toBe(
      amsterdam('2027-01-15T09:15:00')
    )
  })

  it('keeps a day before at the same wall-clock time across a clock change', () => {
    expect(moment('2027-03-29T09:00:00', '-P1D')).toBe(
      amsterdam('2027-03-28T09:00:00')
    )
  })

  it('counts hours exactly across a clock change', () => {
    expect(moment('2027-03-28T03:30:00', '-PT1H')).toBe(
      Date.UTC(2027, 2, 28, 0, 30)
    )
  })

  it('takes the first of a time that happens twice, when the clocks go back', () => {
    // 02:30 on 31 October 2027 comes once in summer time, then again in winter
    expect(moment('2027-10-31T02:30:00', 'PT0S')).toBe(
      Date.UTC(2027, 9, 31, 0, 30)
    )
    expect(moment('2027-10-31T00:00:00', 'PT2H30M', true)).toBe(
      Date.UTC(2027, 9, 31, 0, 30)
    )
  })

  it('reads the offset of a due date without a time on the wall clock', () => {
    expect(moment('2027-03-28T00:00:00', 'PT9H', true)).toBe(
      amsterdam('2027-03-28T09:00:00')
    )
    expect(moment('2027-03-29T00:00:00', '-PT15H', true)).toBe(
      amsterdam('2027-03-28T09:00:00')
    )
  })
})

describe('alertHint', () => {
  const ZONE = 'Europe/Amsterdam'
  // Wednesday 20 January 2027, 10:00 in Amsterdam
  const NOW = DateTime.fromISO('2027-01-20T10:00:00', { zone: ZONE }).toMillis()

  function hint(
    due: string,
    offset: string,
    { showWithoutTime = false, viewerZone = ZONE, locale = 'en-GB' } = {}
  ) {
    return alertHint({ due, showWithoutTime }, offset, {
      timeZone: ZONE,
      viewerZone,
      now: NOW,
      locale,
    })
  }

  it('says when on the clock the locale uses', () => {
    expect(hint('2027-01-21T09:30:00', '-PT15M', { locale: 'en-US' })).toBe(
      'Goes off tomorrow, 9:15 AM'
    )
  })

  it('says when the reminder goes off', () => {
    expect(hint('2027-01-21T09:30:00', '-PT15M')).toBe(
      'Goes off tomorrow, 09:15'
    )
    expect(
      hint('2027-01-25T00:00:00', '-PT15H', { showWithoutTime: true })
    ).toBe('Goes off Sunday, 09:00')
  })

  it('says when in a language that writes its own digits', () => {
    expect(hint('2027-01-25T09:30:00', '-PT15M', { locale: 'ar-EG' })).toBe(
      `Goes off ${dueLabel({ due: '2027-01-25T09:15:00', showWithoutTime: false, completedAt: null }, ZONE, NOW, 'ar-EG').text}`
    )
  })

  it('adds the time where the viewer is, when that zone differs', () => {
    expect(
      hint('2027-01-21T09:30:00', '-PT15M', { viewerZone: 'America/New_York' })
    ).toBe('Goes off tomorrow, 09:15 (03:15 your time)')
  })

  it('names the viewer’s day too, when theirs is another', () => {
    expect(
      hint('2027-01-21T08:30:00', '-PT15M', {
        viewerZone: 'America/Los_Angeles',
      })
    ).toBe('Goes off tomorrow, 08:15 (Wed 20 Jan, 23:15 your time)')
  })

  it("warns when that moment has passed, as the server won't send it", () => {
    expect(hint('2027-01-20T10:30:00', '-PT1H')).toBe(
      "That's already past, so it won't go off"
    )
  })
})
