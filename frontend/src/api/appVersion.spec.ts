import { describe, expect, it } from 'vitest'
import { versionFrom } from './appVersion'

describe('versionFrom', () => {
  it("is the hash in a build's entry file name, which changes with its code", () => {
    expect(versionFrom('/assets/index-B3f9a2c1.js')).toBe('B3f9a2c1')
    expect(versionFrom('https://example.test/assets/index-x_Y-z9.js')).toBe(
      'x_Y-z9'
    )
  })

  it('is development when the page runs from source', () => {
    expect(versionFrom('/src/main.ts')).toBe('development')
    expect(versionFrom(null)).toBe('development')
  })
})
