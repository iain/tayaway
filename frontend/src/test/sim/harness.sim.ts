import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import { SimClient } from './client'
import { scopeState, signUp } from './server'

function ids(objects: { objectType: string; id: string }[]): string[] {
  return objects.map((object) => `${object.objectType}:${object.id}`).sort()
}

describe('the sync simulation harness', () => {
  it('starts a client that loads its workspace from the real server', async () => {
    const { user, workspaceId } = await signUp()

    const client = await SimClient.start(user)

    const scope = Scope.workspace(workspaceId)
    expect(ids(client.app.pool.serverObjectsIn(scope))).toEqual(
      ids(await scopeState(user, scope))
    )
  })

  it('restarts a crashed client from what it stored', async () => {
    const { user, workspaceId } = await signUp()
    const client = await SimClient.start(user)
    client.transport.breakSockets()

    await client.crash()

    expect(client.app.pool.get('workspace', workspaceId)).toBeDefined()
  })
})
