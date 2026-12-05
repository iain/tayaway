import { describe, it, expect, vi } from 'vitest'
import { reactive, nextTick } from 'vue'

const complete = reactive({ value: false })
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({
    isComplete: (scope: string, type: string) =>
      scope === 'workspace:ws-1' && type === 'event' && complete.value,
  }),
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({ currentWorkspaceId: 'ws-1' }),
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
})
