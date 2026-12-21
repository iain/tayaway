import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useWhenEventArrives } from './useWhenEventArrives'

describe('useWhenEventArrives', () => {
  it('waits for the event, and runs once however often it changes', async () => {
    const event = ref<{ id: string } | undefined>()
    const run = vi.fn().mockResolvedValue(undefined)
    useWhenEventArrives(() => event.value, run)
    expect(run).not.toHaveBeenCalled()

    event.value = { id: 'evt-1' }
    await nextTick()
    event.value = { id: 'evt-1' }
    await nextTick()
    expect(run).toHaveBeenCalledTimes(1)

    event.value = { id: 'evt-2' }
    await nextTick()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('runs at once for an event that is already here', () => {
    const run = vi.fn().mockResolvedValue(undefined)
    useWhenEventArrives(() => ({ id: 'evt-1' }), run)
    expect(run).toHaveBeenCalledTimes(1)
  })
})
