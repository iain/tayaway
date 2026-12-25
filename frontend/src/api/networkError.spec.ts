import { describe, it, expect } from 'vitest'
import { isNetworkError } from './networkError'

describe('isNetworkError', () => {
  it.each([
    ['a failed request', new TypeError('Failed to fetch')],
    ['a request that took too long', new DOMException('', 'TimeoutError')],
    ['an aborted request', new DOMException('', 'AbortError')],
    // Such as a captive portal's login page
    ['an answer that is not JSON', new SyntaxError('Unexpected token <')],
    ['the same in Safari', new DOMException('', 'SyntaxError')],
  ])('is true for %s', (_name, error) => {
    expect(isNetworkError(error)).toBe(true)
  })

  it.each([
    ['an answer with a status', { status: 422 }],
    ['any other error', new Error('Odd data')],
    ['another DOMException', new DOMException('', 'QuotaExceededError')],
    ['nothing', undefined],
  ])('is false for %s', (_name, error) => {
    expect(isNetworkError(error)).toBe(false)
  })
})
