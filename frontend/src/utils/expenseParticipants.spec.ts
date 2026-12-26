import { describe, it, expect } from 'vitest'
import { peopleOn } from './expenseParticipants'

const rows = new Map(
  [
    { id: 'row-1', userId: 'user-1', factor: 1 },
    { id: 'row-2', userId: 'user-2', factor: 1 },
    { id: 'own-1', userId: 'user-1', factor: 3 },
  ].map((row) => [row.id, row])
)
const idsOf = (ids: string[] | undefined) =>
  peopleOn(ids, (id) => rows.get(id)).map(({ id }) => id)

describe('peopleOn', () => {
  it('gives the people in their order, without those it does not have', () => {
    expect(idsOf(['row-2', 'unknown', 'row-1'])).toEqual(['row-2', 'row-1'])
  })

  it('gives no one when no one is on it', () => {
    expect(idsOf(undefined)).toEqual([])
  })

  it('counts someone two people added once, as the last one added them', () => {
    expect(idsOf(['row-1', 'row-2', 'own-1'])).toEqual(['own-1', 'row-2'])
  })
})
