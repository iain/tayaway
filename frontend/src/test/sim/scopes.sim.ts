// Which scopes a client files the server's objects under, against the real
// server
import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import type { PoolObject } from '@/types/pool'
import { SimClient } from './client'
import { scopeState, signUp } from './server'

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

describe('scopes', () => {
  // Found replaying a protocol 2 session (doc/sync/bugs-to-verify.md #13):
  // the queue files a replayed response under the workspace its command
  // was queued in, so a workspace created through the queue is filed
  // under the one the user was in, and only there
  it(
    '[SYNC-G-315] files a workspace created through the queue apart from the workspace it was created in',
    { tags: ['known-gap'] },
    async () => {
      const { user, workspaceId } = await signUp()
      const client = await SimClient.start(user)

      void client.run(() =>
        client.app.workspace.createWorkspace('Club', 'Europe/Amsterdam')
      )
      await client.transport.quiet()
      // The response to the direct request is lost, so the queue sends it
      // again (at once here, rather than after its backoff)
      client.transport.pending
        .find((delivery) => delivery.label === 'POST /api/workspaces')!
        .drop()
      await client.transport.quiet()
      void client.run(() => client.app.commandQueue.processQueue())
      await client.transport.deliverAll()

      const scope = Scope.workspace(workspaceId)
      expect(client.app.commandQueue.pendingCount).toBe(0)
      expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(
        byKey(await scopeState(user, scope))
      )
    }
  )
})
