// Generated histories of one user's two devices and another member's
// device in one workspace, against the real server. Each device edits task
// lists while its own network delivers, drops and breaks and it crashes.
// Afterwards the user's other device holds exactly what the other member's
// does, and every device what the server holds: a user's changes reach
// their other device the same way they reach anyone (SYNC-G-902).
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import { SimClient } from './client'
import { debug } from './transport'
import { api, scopeState, signIn, signUp } from './server'
import { byKey, listsIn } from './helpers'
import {
  heal,
  run,
  stepArb,
  withoutPermissions,
  type Model,
  type Step,
} from './manyClients'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const RUN_TIMEOUT_MS = 30_000
// The user's two devices, then the other member's
const DEVICES = 3
const OTHER_MEMBER = 2

async function checkHistory(steps: Step[]): Promise<void> {
  const { user, workspaceId } = await signUp('Owner')
  const { user: member } = await signUp('Member')
  await api(user, 'POST', '/test/add-member', {
    email: member.email,
    workspace_id: workspaceId,
  })
  const scope = Scope.workspace(workspaceId)
  const devices = [
    await SimClient.start(await signIn(user)),
    await SimClient.start(await signIn(user)),
    await SimClient.start(member),
  ]
  const other = devices[OTHER_MEMBER]
  await other.run(() => other.app.workspace.switchWorkspace(workspaceId))
  await other.transport.deliverAll()
  const model: Model = {
    created: new Set(),
    names: new Map(),
    deleted: new Set(),
  }

  for (const step of steps) {
    debug(`step ${JSON.stringify(step)}`)
    await run(devices, model, workspaceId, step)
  }
  debug('phase: heal')
  await heal(devices, scope)

  // Nothing is left to send, and only an edit of a list deleted on
  // another device was refused
  for (const client of devices) {
    expect(client.app.commandQueue.pendingCount).toBe(0)
    expect(
      client.app.commandQueue.rejections.filter(
        (rejection) =>
          ![...model.deleted].some((id) => rejection.path.endsWith(id))
      )
    ).toEqual([])
    expect(client.ledger.resent).toEqual([])
  }
  // Every list any device created is on the server unless one deleted it,
  // with a name one of them gave it
  const server = await scopeState(user, scope)
  const serverLists = listsIn(server, workspaceId)
  expect(serverLists.map((list) => list.id).sort()).toEqual(
    [...model.created].filter((id) => !model.deleted.has(id)).sort()
  )
  for (const list of serverLists) {
    expect([...model.names.get(list.id)!]).toContain(list.name)
  }
  // Each device holds what the server sends its user, and the user's
  // devices hold exactly what the other member's does
  const [first, second] = devices
  expect(byKey(first.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
  expect(byKey(second.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
  expect(byKey(other.app.pool.serverObjectsIn(scope))).toEqual(
    byKey(await scopeState(member, scope))
  )
  expect(withoutPermissions(second.app.pool.serverObjectsIn(scope))).toEqual(
    withoutPermissions(other.app.pool.serverObjectsIn(scope))
  )
}

describe("a user's devices against the real server", () => {
  it(
    "[SYNC-G-902 property] [SYNC-S-031 property] brings every device's changes to the user's other device as to another member's, whatever each device's network and crashes did",
    async () => {
      await fc.assert(
        fc.property(
          fc.array(stepArb(DEVICES), { maxLength: 25 }),
          checkHistory
        ),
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
