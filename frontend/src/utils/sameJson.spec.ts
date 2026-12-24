import { describe, it, expect } from 'vitest'
import { sameJson } from './sameJson'

describe('sameJson', () => {
  it('ignores the order of keys at every level, but not of a list', () => {
    expect(
      sameJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })
    ).toBe(true)
    expect(sameJson([1, 2], [2, 1])).toBe(false)
  })

  it('takes a missing value for null, and nothing else for it', () => {
    expect(sameJson(undefined, null)).toBe(true)
    expect(sameJson('null', null)).toBe(false)
    expect(sameJson('1', 1)).toBe(false)
  })
})
