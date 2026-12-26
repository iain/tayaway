import { describe, it, expect } from 'vitest'
import * as fc from 'fast-check'
import { applyIntent, knownIntents } from '@/api/intents'
import type { PoolObject } from '@/types/pool'

const idArb = fc.constantFrom('a', 'b', 'c')
const currentArb = fc.record({
  id: fc.constant('poll-1'),
  objectType: fc.constant('datePoll'),
  dateRangeIds: fc.option(fc.array(idArb, { maxLength: 4 }), {
    nil: undefined,
  }),
  participantIds: fc.option(fc.array(idArb, { maxLength: 4 }), {
    nil: undefined,
  }),
})
const argsArb = fc.oneof(
  fc.record({ dateRangeId: idArb }),
  fc.record({ added: fc.array(idArb), removed: fc.array(idArb) }),
  fc.anything()
)

describe('intents', () => {
  it.each(knownIntents())(
    '[SYNC-G-405 property] %s gives the same result from the same state every time, and changes nothing',
    async (name) => {
      await fc.assert(
        fc.property(currentArb, argsArb, (current, args) => {
          const before = structuredClone(current)
          const object = structuredClone(current) as unknown as PoolObject

          const first = applyIntent({ name, args }, object)
          const second = applyIntent({ name, args }, object)

          expect(second).toEqual(first)
          expect(object).toEqual(before)
        })
      )
    }
  )
})
