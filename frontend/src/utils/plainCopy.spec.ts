import { describe, it, expect } from 'vitest'
import { isReactive, reactive } from 'vue'
import { plainCopy } from './plainCopy'

describe('plainCopy', () => {
  it('copies nested reactive data as plain data', () => {
    const source = reactive({ days: [{ date: '2026-07-01' }] })

    const copy = plainCopy(source)

    expect(copy).toEqual({ days: [{ date: '2026-07-01' }] })
    expect(isReactive(copy.days[0])).toBe(false)
    expect(() => structuredClone(copy)).not.toThrow()
  })

  it('leaves undefined as it is, which JSON has no text for', () => {
    expect(plainCopy(undefined)).toBeUndefined()
  })
})
