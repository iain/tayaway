import { describe, expect, it } from 'vitest'
import { DateTime } from 'luxon'
import { dueLabel, dueTooltip } from './taskDue'

const ZONE = 'Europe/Amsterdam'
// Wednesday 20 January 2027, 10:00 in Amsterdam
const NOW = DateTime.fromISO('2027-01-20T10:00:00', { zone: ZONE }).toMillis()

function label(due: string, showWithoutTime = true, completedAt = null) {
  return dueLabel({ due, showWithoutTime, completedAt }, ZONE, NOW, 'en-GB')
}

describe('dueLabel', () => {
  it('names today, tomorrow and yesterday', () => {
    expect(label('2027-01-20T00:00:00').text).toBe('Today')
    expect(label('2027-01-21T00:00:00').text).toBe('Tomorrow')
    expect(label('2027-01-19T00:00:00').text).toBe('Yesterday')
  })

  it('names a weekday within the coming week', () => {
    expect(label('2027-01-25T00:00:00').text).toBe('Monday')
  })

  it('gives the date further out, and the year when it differs', () => {
    expect(label('2027-02-03T00:00:00').text).toBe('Wed 3 Feb')
    expect(label('2028-02-03T00:00:00').text).toBe('Thu, 3 Feb 2028')
  })

  it('adds the time when the due date has one', () => {
    expect(label('2027-01-21T09:30:00', false).text).toBe('Tomorrow, 09:30')
  })

  it('reads "today" in the workspace zone, not the device zone', () => {
    // 23:30 on the 20th in Amsterdam is already the 21st in Auckland
    const late = DateTime.fromISO('2027-01-20T23:30:00', {
      zone: ZONE,
    }).toMillis()
    const due = {
      due: '2027-01-21T00:00:00',
      showWithoutTime: true,
      completedAt: null,
    }

    expect(dueLabel(due, ZONE, late, 'en-GB').text).toBe('Tomorrow')
    expect(dueLabel(due, 'Pacific/Auckland', late, 'en-GB').text).toBe('Today')
  })

  describe('overdue', () => {
    it('is a day that has passed', () => {
      expect(label('2027-01-19T00:00:00').overdue).toBe(true)
      expect(label('2027-01-20T00:00:00').overdue).toBe(false)
    })

    it('is a time that has passed, the same day', () => {
      expect(label('2027-01-20T09:00:00', false).overdue).toBe(true)
      expect(label('2027-01-20T11:00:00', false).overdue).toBe(false)
    })

    it('is never a completed task', () => {
      const done = dueLabel(
        {
          due: '2027-01-19T00:00:00',
          showWithoutTime: true,
          completedAt: '2027-01-20T08:00:00.000Z',
        },
        ZONE,
        NOW,
        'en-GB'
      )

      expect(done.overdue).toBe(false)
    })
  })
})

describe('dueTooltip', () => {
  function tooltip(due: string, showWithoutTime: boolean, viewerZone: string) {
    return dueTooltip({ due, showWithoutTime }, ZONE, viewerZone, 'en-GB')
  }

  it('writes the times on the clock the locale uses', () => {
    expect(
      dueTooltip(
        { due: '2027-01-21T20:00:00', showWithoutTime: false },
        ZONE,
        'America/New_York',
        'en-US'
      )
    ).toMatch(/^8:00 PM .+ \(Europe\/Amsterdam\) · 2:00 PM your time$/)
    expect(
      dueLabel(
        {
          due: '2027-01-21T09:30:00',
          showWithoutTime: false,
          completedAt: null,
        },
        ZONE,
        NOW,
        'en-US'
      ).text
    ).toBe('Tomorrow, 9:30 AM')
  })

  it('names the workspace zone', () => {
    expect(tooltip('2027-01-21T20:00:00', false, ZONE)).toBe(
      '20:00 CET (Europe/Amsterdam)'
    )
  })

  it('adds the time where the viewer is, when that zone differs', () => {
    expect(tooltip('2027-01-21T20:00:00', false, 'America/New_York')).toBe(
      '20:00 CET (Europe/Amsterdam) · 14:00 your time'
    )
  })

  it('adds the day where the viewer is, when that differs too', () => {
    expect(tooltip('2027-01-21T20:00:00', false, 'Pacific/Auckland')).toBe(
      '20:00 CET (Europe/Amsterdam) · Fri 22 Jan, 08:00 your time'
    )
  })

  it('follows the clock change in both zones', () => {
    // Amsterdam is on summer time from 28 March, New York already since the 14th
    expect(tooltip('2027-03-29T09:00:00', false, 'America/New_York')).toBe(
      '09:00 CEST (Europe/Amsterdam) · 03:00 your time'
    )
  })

  it('names only the zone of a due date without a time', () => {
    expect(tooltip('2027-01-21T00:00:00', true, 'America/New_York')).toBe(
      'All day · Europe/Amsterdam'
    )
  })
})
