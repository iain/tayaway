import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import { SimClient } from './client'
import { POOL_CACHE } from './helpers'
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

  // A page loads its modules for itself: a start's code, crashed or not,
  // must not load the modules of the start that came after it
  it('gives a crashed start no module once it died', async () => {
    const { user } = await signUp()
    const client = await SimClient.start(user)
    let resume!: () => void
    const resumed = new Promise<void>((resolve) => {
      resume = resolve
    })
    const imported = client.run(async () => {
      await resumed
      await import('@/stores/auth')
      return 'loaded'
    })

    await client.crash()
    resume()

    expect(await Promise.race([imported, idle(100)])).toBe('never')
  })

  it("gives a start that lives on its own modules, not a later start's", async () => {
    const { user } = await signUp()
    const first = await SimClient.start(user)
    await SimClient.start(user)

    const pool = await first.run(async () => {
      const { useObjectPoolStore } = await import('@/stores/objectPool')
      return useObjectPoolStore()
    })

    expect(pool).toBe(first.app.pool)
  })

  // Under load the app takes a while between one step of its work and the
  // next; it is not quiet while it is still at work on its storage
  it('is not quiet while the app works on its storage before it sends', async () => {
    const { user } = await signUp()
    const client = await SimClient.start(user)
    let begin!: () => void
    const begun = new Promise<void>((resolve) => {
      begin = resolve
    })
    void client.run(async () => {
      const { getPendingCommands } = await import('@/api/commandDb')
      await getPendingCommands()
      begin()
      await idle(20)
      await getPendingCommands()
      await idle(20)
      await fetch('/api/auth/me')
    })

    await begun
    await client.transport.quiet()

    // The app's ping comes by the clock, so its answer may be waiting too
    const responses = client.transport.pending
      .map((delivery) => delivery.label)
      .filter((label) => !label.startsWith('socket '))
    expect(responses).toEqual(['GET /api/auth/me'])
  })

  it('knows when the app has loaded everything', async () => {
    const { user, workspaceId } = await signUp()
    const client = await SimClient.start(user)
    await client.crash({ forget: [POOL_CACHE], settle: false })
    expect(client.app.websocket.caughtUpScopes).toEqual([])

    await client.untilCaughtUp(workspaceId)

    expect(client.app.websocket.caughtUpScopes).toContain(
      Scope.workspace(workspaceId)
    )
  })

  it('says so when the app never finishes loading', async () => {
    const { user, workspaceId } = await signUp()
    const client = await SimClient.start(user)
    await client.crash({ settle: false })
    client.transport.kill()

    await expect(
      client.untilCaughtUp(workspaceId, { limitMs: 100 })
    ).rejects.toThrow('did not catch up')
  })

  // Waiting for them would slow down every later step of the history, until
  // it takes longer than a run may
  it('does not wait for the answer to a pull on a lost connection', async () => {
    const { user, workspaceId } = await signUp()
    const client = await SimClient.start(user)
    client.transport.breakSockets()
    client.run(() =>
      client.app.websocket.pullScope(Scope.workspace(workspaceId))
    )

    const before = Date.now()
    await client.transport.quiet()

    expect(Date.now() - before).toBeLessThan(1_000)
  })
})

async function idle(ms: number): Promise<'never'> {
  await new Promise((resolve) => setTimeout(resolve, ms))
  return 'never'
}
