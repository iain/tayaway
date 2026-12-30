// A user moving between two workspaces while their other device changes
// both, against the real server: both hold what the server holds, whichever
// is showing, however the messages arrive and whenever the app crashes.
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import { SimClient } from './client'
import { byKey, listsIn, picked, simRun } from './helpers'
import { api, createElsewhere, scopeState, signUp } from './server'
import { debug } from './transport'

const SIM = simRun(30_000)

type Step =
  | { kind: 'switch' }
  // The workspaces are numbered, whichever is showing
  | { kind: 'createElsewhere'; workspace: number }
  | { kind: 'deleteElsewhere'; workspace: number; pick: number }
  // What arrived so far reaches the app, or only its first message
  | { kind: 'settle' }
  | { kind: 'deliverOne' }
  | { kind: 'breakSockets' }
  | { kind: 'hideAndShow' }
  | { kind: 'crash' }

const workspaceArb = fc.nat({ max: 1 })

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ kind: 'switch' as const }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('createElsewhere' as const),
      workspace: workspaceArb,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('deleteElsewhere' as const),
      workspace: workspaceArb,
      pick: fc.nat({ max: 10 }),
    }),
  },
  { weight: 3, arbitrary: fc.constant({ kind: 'settle' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'deliverOne' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'breakSockets' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'hideAndShow' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'crash' as const }) }
)

async function switchTo(client: SimClient, workspaceId: string): Promise<void> {
  await client.run(() => client.app.workspace.switchWorkspace(workspaceId))
}

function showing(client: SimClient): string {
  return client.app.workspace.currentWorkspaceId!
}

async function checkHistory(steps: Step[]): Promise<void> {
  const { user, workspaceId } = await signUp()
  const second = crypto.randomUUID()
  await api(user, 'POST', '/workspaces', {
    id: second,
    name: 'Club',
    timezone: 'Europe/Amsterdam',
  })
  const workspaces = [workspaceId, second]
  const lists = new Map<string, string[]>()
  for (const id of workspaces) {
    lists.set(id, [
      await createElsewhere(user, id, 'Packing'),
      await createElsewhere(user, id, 'Packing'),
    ])
  }
  const client = await SimClient.start(user)

  const other = () => workspaces.find((id) => id !== showing(client))!

  // The other one can still be loading, after a start
  const expectInStep = async () => {
    for (const id of workspaces) {
      const scope = Scope.workspace(id)
      const isCaughtUp = client.app.websocket.caughtUpScopes.includes(scope)
      if (id === showing(client) || isCaughtUp) {
        await expectAsOnServer(id)
      }
    }
  }

  const expectAsOnServer = async (id: string) => {
    const server = await scopeState(user, Scope.workspace(id))
    expect(byKey(client.app.pool.serverObjectsIn(Scope.workspace(id)))).toEqual(
      byKey(server)
    )
    expect(
      listsIn(client.localState(), id)
        .map((list) => list.id)
        .sort()
    ).toEqual([...lists.get(id)!].sort())
  }

  for (const step of steps) {
    debug(`step ${JSON.stringify(step)}`)
    switch (step.kind) {
      case 'switch':
        await switchTo(client, other())
        break
      case 'createElsewhere': {
        const id = workspaces[step.workspace]
        lists.get(id)!.push(await createElsewhere(user, id, 'Packing'))
        client.transport.expectPush()
        break
      }
      case 'deleteElsewhere': {
        const id = workspaces[step.workspace]
        const list = picked(lists.get(id)!, step.pick)
        if (list) {
          await api(user, 'DELETE', `/task-lists/${list}`)
          lists.set(
            id,
            lists.get(id)!.filter((kept) => kept !== list)
          )
          client.transport.expectPush()
        }
        break
      }
      case 'settle':
        await client.transport.deliverAll()
        if (client.app.websocket.state === 'authenticated') {
          await expectInStep()
        }
        break
      case 'deliverOne':
        await client.transport.quiet()
        client.transport.pending[0]?.deliver()
        break
      case 'breakSockets':
        client.transport.breakSockets()
        break
      case 'hideAndShow':
        client.hideAndShow()
        break
      case 'crash':
        await client.crash()
        break
    }
  }

  // A new start connects, whatever the history left of the connection, and
  // then has each workspace from what the device stored of it
  await client.crash()
  for (const id of workspaces) {
    await client.untilCaughtUp(id)
    await expectAsOnServer(id)
  }
  await switchTo(client, other())
  await expectAsOnServer(showing(client))
}

describe('switching workspaces against the real server', () => {
  // The deletion had reached the app, which moved its cursor past it, but
  // not yet its storage
  it('[SYNC-G-303] keeps a list gone that was deleted right before the user went to another workspace', async () => {
    await checkHistory([
      { kind: 'hideAndShow' },
      { kind: 'settle' },
      { kind: 'deleteElsewhere', workspace: 0, pick: 0 },
      { kind: 'deleteElsewhere', workspace: 1, pick: 0 },
      { kind: 'settle' },
      { kind: 'switch' },
      { kind: 'settle' },
      { kind: 'switch' },
      { kind: 'settle' },
    ])
  })

  it(
    '[SYNC-G-303 property] [SYNC-G-315 property] shows what the server holds in each workspace, whatever changed while the user was in the other',
    async () => {
      await fc.assert(
        fc.property(fc.array(stepArb, { maxLength: 20 }), checkHistory),
        SIM.options
      )
    },
    SIM.testTimeoutMs
  )
})
