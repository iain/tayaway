// A user moving between two workspaces while their other device changes
// both, against the real server: whichever workspace shows, it holds what
// the server holds, however the messages arrive and whenever the app
// crashes.
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import { SimClient } from './client'
import { byKey, listsIn, picked } from './helpers'
import { api, scopeState, signUp } from './server'
import type { SimUser } from './server'
import { debug } from './transport'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const RUN_TIMEOUT_MS = 30_000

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

async function createElsewhere(
  user: SimUser,
  workspaceId: string
): Promise<string> {
  const id = crypto.randomUUID()
  await api(user, 'POST', '/task-lists', {
    id,
    name: 'Packing',
    workspace_id: workspaceId,
  })
  return id
}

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
      await createElsewhere(user, id),
      await createElsewhere(user, id),
    ])
  }
  const client = await SimClient.start(user)

  const other = () => workspaces.find((id) => id !== showing(client))!

  // Shows what the server has, in the workspace that is showing
  const expectInStep = async () => {
    const id = showing(client)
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
        lists.get(id)!.push(await createElsewhere(user, id))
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
  // then shows each workspace from what the device stored of it
  await client.crash()
  await expectInStep()
  for (let visit = 0; visit < 2; visit += 1) {
    await switchTo(client, other())
    await client.transport.deliverAll()
    await expectInStep()
  }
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
        {
          numRuns: RUNS,
          plugins: [fc.timeout(RUN_TIMEOUT_MS)],
          seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
          path: process.env.SIM_PATH,
        }
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
