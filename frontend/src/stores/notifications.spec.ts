import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNotificationsStore } from './notifications'

describe('notifications store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('goes after its time, and says so', () => {
    const store = useNotificationsStore()
    const onDismiss = vi.fn()
    store.showInfo('Task deleted', { duration: 10_000, onDismiss })

    vi.advanceTimersByTime(9_999)
    expect(store.notifications).toHaveLength(1)
    vi.advanceTimersByTime(1)

    expect(store.notifications).toHaveLength(0)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('waits while paused, then takes the time it had left', () => {
    const store = useNotificationsStore()
    const id = store.showInfo('Task deleted', { duration: 10_000 })

    vi.advanceTimersByTime(4_000)
    store.pause(id)
    vi.advanceTimersByTime(60_000)
    expect(store.notifications).toHaveLength(1)

    store.resume(id)
    vi.advanceTimersByTime(5_999)
    expect(store.notifications).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(store.notifications).toHaveLength(0)
  })

  it('says it went once, when closed before its time', () => {
    const store = useNotificationsStore()
    const onDismiss = vi.fn()
    const id = store.showInfo('Task deleted', { onDismiss })

    store.dismiss(id)
    vi.advanceTimersByTime(60_000)

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
