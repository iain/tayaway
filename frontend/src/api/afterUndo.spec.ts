import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendAfterUndo, sendWithoutUndo } from './afterUndo'

describe('sendAfterUndo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(async () => {
    await sendWithoutUndo()
    vi.useRealTimers()
  })

  it('sends once Undo is no longer offered', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    sendAfterUndo(send, 4000)

    await vi.advanceTimersByTimeAsync(3999)
    expect(send).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledOnce()
  })

  it('never sends what was undone in time', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    const undo = sendAfterUndo(send, 4000)

    expect(undo()).toBe(true)
    await vi.advanceTimersByTimeAsync(4000)
    await sendWithoutUndo()

    expect(send).not.toHaveBeenCalled()
  })

  it('says when it is too late to undo', async () => {
    const undo = sendAfterUndo(vi.fn().mockResolvedValue(undefined), 4000)
    await sendWithoutUndo()

    expect(undo()).toBe(false)
  })

  it('sends at once, and only once, when there is no time left to undo', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    sendAfterUndo(send, 4000)

    await sendWithoutUndo()
    expect(send).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(4000)
    expect(send).toHaveBeenCalledOnce()
  })

  it('waits for one that is already on its way', async () => {
    let answer = () => {}
    const send = () => new Promise<void>((resolve) => (answer = resolve))
    sendAfterUndo(send, 4000)
    await vi.advanceTimersByTimeAsync(4000)

    const done = vi.fn()
    void sendWithoutUndo().then(done)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).not.toHaveBeenCalled()

    answer()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledOnce()
  })

  it('goes on when one is refused', async () => {
    const other = vi.fn().mockResolvedValue(undefined)
    sendAfterUndo(vi.fn().mockRejectedValue(new Error('Refused')), 4000)
    sendAfterUndo(other, 4000)

    await expect(sendWithoutUndo()).resolves.toBeUndefined()
    expect(other).toHaveBeenCalledOnce()
  })

  it('sends when the page closes', () => {
    const send = vi.fn().mockResolvedValue(undefined)
    sendAfterUndo(send, 4000)

    window.dispatchEvent(new Event('pagehide'))

    expect(send).toHaveBeenCalledOnce()
  })
})
