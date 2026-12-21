import { describe, it, expect, vi } from 'vitest'
import { reactive, nextTick } from 'vue'

const socket = reactive({ caughtUpScopes: [] as string[] })
const workspaces = reactive({ currentWorkspaceId: 'ws-1' })
vi.mock('@/stores/websocket', () => ({ useWebSocketStore: () => socket }))
vi.mock('@/stores/workspace', () => ({ useWorkspaceStore: () => workspaces }))

import { useCaughtUp } from './useCaughtUp'

describe('useCaughtUp', () => {
  it('is false on the cache alone, and true once the server has caught the workspace up', async () => {
    const caughtUp = useCaughtUp()
    expect(caughtUp.value).toBe(false)

    socket.caughtUpScopes = ['workspace:ws-1']
    await nextTick()

    expect(caughtUp.value).toBe(true)
  })

  it('is about the workspace now showing', async () => {
    socket.caughtUpScopes = ['workspace:ws-1']
    const caughtUp = useCaughtUp()

    workspaces.currentWorkspaceId = 'ws-2'
    await nextTick()

    expect(caughtUp.value).toBe(false)
  })
})
