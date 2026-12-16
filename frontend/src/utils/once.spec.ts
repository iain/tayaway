import { describe, expect, it, vi } from 'vitest'
import { once } from './once'

describe('once', () => {
  it('runs the change on the first call only', () => {
    const change = vi.fn()
    const show = once(change)

    show.run()
    show.run()

    expect(change).toHaveBeenCalledOnce()
  })
})
