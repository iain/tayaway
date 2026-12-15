import { afterEach, describe, expect, it } from 'vitest'
import { activeScopeId, provideActiveScopeId } from './activeScope'

describe('active scope', () => {
  afterEach(() => provideActiveScopeId(() => null))

  it('is nothing until the host says what it is looking at', () => {
    expect(activeScopeId()).toBeNull()
  })

  it('asks the host each time, so a switch is seen', () => {
    let current: string | null = 'a'
    provideActiveScopeId(() => current)
    expect(activeScopeId()).toBe('a')

    current = 'b'
    expect(activeScopeId()).toBe('b')
  })

  it('treats an undefined answer as nothing', () => {
    provideActiveScopeId(() => undefined)
    expect(activeScopeId()).toBeNull()
  })
})
