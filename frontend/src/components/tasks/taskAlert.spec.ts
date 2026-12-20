import { describe, expect, it } from 'vitest'
import { alertChoices, alertLabel } from './taskAlert'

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
    expect(alertLabel('PT9H', true)).toBe('On the day, 09:00')
    expect(alertLabel('-PT15H', true)).toBe('The day before, 09:00')
    expect(alertLabel('-P1DT15H', true)).toBe('2 days before, 09:00')
    expect(alertLabel('PT0S', true)).toBe('On the day, 00:00')
    expect(alertLabel('P1DT8H30M', true)).toBe('The day after, 08:30')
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
    expect(alertChoices(true)).toEqual([
      { offset: 'PT9H', label: 'On the day, 09:00' },
      { offset: '-PT15H', label: 'The day before, 09:00' },
    ])
  })
})
