import { describe, it, expect, vi } from 'vitest'
import { reactive, nextTick } from 'vue'

const complete = reactive({ value: false })
const eventComplete = reactive({ value: false })
// As the store has it: a first part completes the event it put first,
// which is none when nothing was focused
const firstPart = reactive({ arrived: false, eventId: undefined })
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({
    isComplete: (scope: string, type: string) =>
      scope === 'workspace:ws-1' && type === 'event' && complete.value,
    isEventComplete: (scope: string, eventId: string | undefined) =>
      scope === 'workspace:ws-2' &&
      ((eventId === 'evt-1' && eventComplete.value) ||
        (firstPart.arrived && firstPart.eventId === eventId)),
  }),
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({ currentWorkspaceId: 'ws-1' }),
}))
// The event is in another workspace than the current one
vi.mock('@/stores/objectPool', () => ({
  useObjectPoolStore: () => ({
    get: (_type: string, id: string) => {
      if (id === 'evt-1') {
        return { id, workspaceId: 'ws-2' }
      } else {
        return undefined
      }
    },
  }),
}))

import { useCollectionReady } from './useCollectionReady'

describe('useCollectionReady', () => {
  it('[SYNC-G-205] tells "not loaded yet" from "empty" for the current workspace', async () => {
    const ready = useCollectionReady('event')
    expect(ready.value).toBe(false)

    complete.value = true
    await nextTick()

    expect(ready.value).toBe(true)
  })

  it('[SYNC-G-205] keeps a whole collection loading through a first part that put no event first', async () => {
    firstPart.arrived = true

    expect(useCollectionReady('expense').value).toBe(false)
    firstPart.arrived = false
  })

  it("[SYNC-G-205] tells them apart for one event's collection, in the event's workspace", async () => {
    const ready = useCollectionReady('expense', 'evt-1')
    expect(ready.value).toBe(false)

    eventComplete.value = true
    await nextTick()

    expect(ready.value).toBe(true)
  })

  it('[SYNC-G-205] has nothing ready of an event this device lacks', () => {
    expect(useCollectionReady('expense', 'evt-9').value).toBe(false)
  })
})
