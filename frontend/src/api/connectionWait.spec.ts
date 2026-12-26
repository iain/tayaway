import { reactive } from 'vue'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { waitBetweenAttempts } from './connectionWait'

const socket = reactive({ state: 'disconnected' })
vi.mock('@/stores/websocket', () => ({ useWebSocketStore: () => socket }))

describe('waitBetweenAttempts', () => {
  let attempts: ReturnType<typeof waitBetweenAttempts>

  beforeEach(() => {
    vi.useFakeTimers()
    socket.state = 'disconnected'
    attempts = waitBetweenAttempts()
  })

  afterEach(() => {
    attempts.stop()
    vi.useRealTimers()
  })

  function comeOnline(): void {
    window.dispatchEvent(new Event('online'))
  }

  // Whether the wait ended early, or null while it goes on
  function waitFor(ms: number): { ended: boolean | null } {
    const result: { ended: boolean | null } = { ended: null }
    void attempts.wait(ms).then((early) => (result.ended = early))
    return result
  }

  it('waits as long as asked without a sign of a connection', async () => {
    const waiting = waitFor(1_000)

    await vi.advanceTimersByTimeAsync(999)
    expect(waiting.ended).toBeNull()
    await vi.advanceTimersByTimeAsync(1)

    expect(waiting.ended).toBe(false)
  })

  it.each([
    ['the browser comes online', comeOnline],
    ['the socket connects', () => (socket.state = 'authenticated')],
  ])('stops waiting when %s', async (_what, comeBack) => {
    const waiting = waitFor(30_000)

    comeBack()
    await vi.advanceTimersByTimeAsync(0)

    expect(waiting.ended).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("doesn't wait when the connection came back during the attempt", async () => {
    comeOnline()

    const waiting = waitFor(30_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(waiting.ended).toBe(true)

    const next = waitFor(30_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(next.ended).toBeNull()
  })

  it('no longer listens once stopped', async () => {
    attempts.stop()

    comeOnline()
    socket.state = 'authenticated'

    const waiting = waitFor(30_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(waiting.ended).toBeNull()
  })
})
