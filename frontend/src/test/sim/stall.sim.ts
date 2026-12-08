// A connection that stops delivering without closing, against the real server
import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import type { PoolObject } from '@/types/pool'
import { SimClient } from './client'
import { api, scopeState, signUp } from './server'
import { hideAndShow } from './setup'

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

describe('stalled connection', () => {
  it('[SYNC-G-1006] gives up on a socket that stops delivering, and catches up on a new one', async () => {
    const { user, workspaceId } = await signUp()
    const client = await SimClient.start(user)
    await client.transport.deliverAll()
    expect(client.app.websocket.state).toBe('authenticated')

    // The user comes back to the app: it pings at once, and the server's
    // pong, like everything after it, never arrives
    hideAndShow()
    await api(user, 'POST', '/task-lists', {
      id: crypto.randomUUID(),
      name: 'Made during the stall',
      workspace_id: workspaceId,
    })
    await new Promise((resolve) => setTimeout(resolve, 5_500))
    expect(client.app.websocket.state).not.toBe('authenticated')

    await client.transport.deliverAll()
    const scope = Scope.workspace(workspaceId)
    expect(client.app.websocket.state).toBe('authenticated')
    expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(
      byKey(await scopeState(user, scope))
    )
  }, 20_000)
})
