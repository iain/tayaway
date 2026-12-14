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

  it('crashes just before the transaction it was armed for', async () => {
    const { user } = await signUp()
    const client = await SimClient.start(user)
    client.armCrash(0)

    void client.run(() => client.app.taskLists.createTaskList('Groceries'))
    await client.transport.quiet()
    expect(client.struck).toBe(true)
    const strike = await client.finishCrash()

    // The create's command was the transaction cut off: neither stored
    // nor shown
    expect(strike.commands).toEqual([])
    expect(
      strike.shown.some((object) => object.objectType === 'taskList')
    ).toBe(false)
    expect(client.app.pool.getAll('taskList')).toEqual([])
  })

  // A dead start's reconnect, fired while the next start loads its modules,
  // would import them half-evaluated
  it("runs a start's timers only while it lives", async () => {
    const { user } = await signUp()
    const client = await SimClient.start(user)
    const fired: string[] = []
    client.run(() => {
      setTimeout(() => fired.push('crashed start'), 20)
    })

    await client.crash()
    client.run(() => {
      setTimeout(() => fired.push('live start'), 20)
    })
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(fired).toEqual(['live start'])
  })
})
