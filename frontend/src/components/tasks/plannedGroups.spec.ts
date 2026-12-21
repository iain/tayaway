import { describe, it, expect } from 'vitest'
import { plannedGroups, plannedDueText } from './plannedGroups'
import { makeTaskItem } from '@/test/factories'

// Tuesday 12 January 2027, 12:00 in Amsterdam
const ZONE = 'Europe/Amsterdam'
const NOW = Date.parse('2027-01-12T11:00:00.000Z')

function due(at: string) {
  return makeTaskItem({ content: at, due: at, showWithoutTime: false })
}

function day(date: string) {
  return makeTaskItem({
    content: date,
    due: `${date}T00:00:00`,
    showWithoutTime: true,
  })
}

function contents(groups: ReturnType<typeof plannedGroups>) {
  return groups.map((group) => [
    group.key,
    group.items.map((item) => item.content),
  ])
}

describe('plannedGroups', () => {
  it('groups open tasks with a due date by when they are due', () => {
    const groups = plannedGroups(
      [
        day('2027-01-11'),
        day('2027-01-12'),
        day('2027-01-13'),
        day('2027-01-15'),
        day('2027-01-18'),
        day('2027-01-19'),
      ],
      ZONE,
      NOW
    )

    expect(contents(groups)).toEqual([
      ['overdue', ['2027-01-11']],
      ['today', ['2027-01-12']],
      ['tomorrow', ['2027-01-13']],
      ['week', ['2027-01-15', '2027-01-18']],
      ['later', ['2027-01-19']],
    ])
  })

  it('leaves out done tasks, tasks without a date, and empty groups', () => {
    const groups = plannedGroups(
      [
        makeTaskItem({ content: 'Undated' }),
        makeTaskItem({
          content: 'Done',
          due: '2027-01-12T00:00:00',
          showWithoutTime: true,
          completedAt: '2027-01-12T08:00:00.000Z',
        }),
        day('2027-01-13'),
      ],
      ZONE,
      NOW
    )

    expect(contents(groups)).toEqual([['tomorrow', ['2027-01-13']]])
  })

  it('keeps a task just ticked off where it was, for the pause', () => {
    const ticked = makeTaskItem({
      content: 'Ticked',
      due: '2027-01-11T00:00:00',
      showWithoutTime: true,
      completedAt: '2027-01-12T11:00:00.000Z',
    })

    const groups = plannedGroups([ticked], ZONE, NOW, {
      held: new Set([ticked.id]),
    })

    expect(contents(groups)).toEqual([['overdue', ['Ticked']]])
  })

  it('counts a time already past today as overdue', () => {
    const groups = plannedGroups(
      [
        makeTaskItem({ content: 'Morning', due: '2027-01-12T09:00:00' }),
        makeTaskItem({ content: 'Evening', due: '2027-01-12T18:00:00' }),
      ],
      ZONE,
      NOW
    )

    expect(contents(groups)).toEqual([
      ['overdue', ['Morning']],
      ['today', ['Evening']],
    ])
  })

  it('puts a day’s tasks without a time first, then by time', () => {
    const groups = plannedGroups(
      [
        makeTaskItem({ content: 'At 20', due: '2027-01-13T20:00:00' }),
        makeTaskItem({ content: 'At 8', due: '2027-01-13T08:00:00' }),
        makeTaskItem({
          content: 'All day',
          due: '2027-01-13T00:00:00',
          showWithoutTime: true,
        }),
      ],
      ZONE,
      NOW
    )

    expect(contents(groups)).toEqual([
      ['tomorrow', ['All day', 'At 8', 'At 20']],
    ])
  })

  it('puts tasks due at once in the order of their lists, then of their places', () => {
    const tomorrow = {
      due: '2027-01-13T00:00:00',
      showWithoutTime: true,
    }
    const groups = plannedGroups(
      [
        // Rent is at the top of Home, Milk lower down Shop
        makeTaskItem({
          content: 'Rent',
          taskListId: 'home',
          position: 500,
          ...tomorrow,
        }),
        makeTaskItem({
          content: 'Milk',
          taskListId: 'shop',
          position: 1000,
          ...tomorrow,
        }),
        makeTaskItem({
          content: 'Eggs',
          taskListId: 'shop',
          position: 2000,
          ...tomorrow,
        }),
      ],
      ZONE,
      NOW,
      { listOrder: ['shop', 'home'] }
    )

    expect(contents(groups)).toEqual([['tomorrow', ['Milk', 'Eggs', 'Rent']]])
  })

  it('reads today in the workspace’s zone, not the device’s', () => {
    // 23:30 on the 12th in New York is already the 13th in Amsterdam
    const lateInNewYork = Date.parse('2027-01-13T04:30:00.000Z')

    const groups = plannedGroups([day('2027-01-13')], ZONE, lateInNewYork)

    expect(contents(groups)).toEqual([['today', ['2027-01-13']]])
  })
})

describe('plannedDueText', () => {
  it('says only what the group doesn’t: the time today and tomorrow', () => {
    expect(
      plannedDueText(due('2027-01-13T09:30:00'), 'tomorrow', ZONE, 'en-GB', NOW)
    ).toBe('09:30')
    expect(
      plannedDueText(day('2027-01-13'), 'tomorrow', ZONE, 'en-GB', NOW)
    ).toBe(null)
  })

  it('names the weekday in the next 7 days, and the date later', () => {
    expect(plannedDueText(day('2027-01-15'), 'week', ZONE, 'en-GB', NOW)).toBe(
      'Friday'
    )
    expect(
      plannedDueText(due('2027-01-15T09:30:00'), 'week', ZONE, 'en-GB', NOW)
    ).toBe('Friday, 09:30')
    expect(plannedDueText(day('2027-02-03'), 'later', ZONE, 'en-GB', NOW)).toBe(
      'Wed 3 Feb'
    )
  })

  it('gives an overdue task its whole date', () => {
    expect(
      plannedDueText(day('2027-01-11'), 'overdue', ZONE, 'en-GB', NOW)
    ).toBe('Yesterday')
  })
})
