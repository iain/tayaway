// Generated histories of a member's device while another owner of the
// workspace changes roles and memberships, against the real server: the
// permissions the device holds are the ones the server would send it now,
// whenever it has caught up, whatever the network lost on the way.
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolObject } from '@/types/pool'
import { SimClient } from './client'
import { debug } from './transport'
import {
  api,
  API_HEADERS,
  scopeState,
  signUp,
  SIM_SERVER,
  type SimUser,
} from './server'
import { hideAndShow, realFetch } from './setup'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const RUN_TIMEOUT_MS = 20_000

type Role = 'member' | 'admin' | 'owner'

type Step =
  // The other owner gives the device's user, or a third member, a role
  | { kind: 'role'; who: 'self' | 'third'; role: Role }
  // The third member leaves the workspace, or joins it again
  | { kind: 'leave' }
  | { kind: 'join' }
  | { kind: 'deliver'; pick: number }
  | { kind: 'drop'; pick: number }
  // A sync message delivered again, late, as a server may send one
  | { kind: 'replay'; pick: number }
  | { kind: 'break' }
  | { kind: 'pull' }
  | { kind: 'crash' }
  | { kind: 'crashSoon'; after: number }
  // The user comes back to the app and it catches up
  | { kind: 'converge' }

const roleArb = fc.constantFrom<Role>('member', 'admin', 'owner')
const pickArb = fc.nat({ max: 20 })

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('role' as const),
      who: fc.constantFrom<'self' | 'third'>('self', 'third'),
      role: roleArb,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'leave' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'join' as const }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('deliver' as const),
      pick: pickArb,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant('drop' as const), pick: pickArb }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('replay' as const),
      pick: pickArb,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'break' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'pull' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'crash' as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('crashSoon' as const),
      after: fc.nat({ max: 4 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'converge' as const }) }
)

// The workspace as the history changes it: who the other owner is, and the
// third member's membership while they have one
type World = {
  self: SimUser
  owner: SimUser
  third: SimUser
  workspaceId: string
  selfMemberId: string
  thirdMemberId: string | null
}

function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

async function addMember(
  owner: SimUser,
  user: SimUser,
  workspaceId: string
): Promise<string> {
  const { member_id } = await api<{ member_id: string }>(
    owner,
    'POST',
    '/test/add-member',
    { email: user.email, workspace_id: workspaceId }
  )
  return member_id
}

async function removeMember(user: SimUser, workspaceId: string) {
  const response = await realFetch(`${SIM_SERVER}/api/test/remove-member`, {
    method: 'POST',
    headers: API_HEADERS,
    body: JSON.stringify({ email: user.email, workspace_id: workspaceId }),
  })
  expect(response.status).toBe(204)
}

async function setRole(owner: SimUser, memberId: string, role: Role) {
  await api(owner, 'PUT', `/members/${memberId}`, { role })
}

// The device's user signs up into a workspace of their own and makes
// another user a second owner, who changes roles from then on. A third
// member gives the device someone else's role to see change.
async function setUp(): Promise<World> {
  const { user: self, workspaceId } = await signUp('Self')
  const { user: owner } = await signUp('Owner')
  const { user: third } = await signUp('Third')
  const ownerMemberId = await addMember(self, owner, workspaceId)
  await setRole(self, ownerMemberId, 'owner')
  const thirdMemberId = await addMember(self, third, workspaceId)
  const { objects } = await api<{
    objects: { id: string; userId: string }[]
  }>(self, 'GET', `/members?workspace_id=${workspaceId}`)
  const selfMemberId = objects.find((member) => member.userId === self.id)!.id
  return { self, owner, third, workspaceId, selfMemberId, thirdMemberId }
}

async function change(client: SimClient, world: World, step: Step) {
  if (step.kind === 'role' && step.who === 'self') {
    await setRole(world.owner, world.selfMemberId, step.role)
    client.transport.expectPush()
  } else if (step.kind === 'role' && world.thirdMemberId) {
    await setRole(world.owner, world.thirdMemberId, step.role)
    client.transport.expectPush()
  } else if (step.kind === 'leave' && world.thirdMemberId) {
    await removeMember(world.third, world.workspaceId)
    world.thirdMemberId = null
    client.transport.expectPush()
  } else if (step.kind === 'join' && !world.thirdMemberId) {
    world.thirdMemberId = await addMember(
      world.owner,
      world.third,
      world.workspaceId
    )
    client.transport.expectPush()
  }
}

async function run(client: SimClient, world: World, step: Step) {
  const scope = Scope.workspace(world.workspaceId)
  if (step.kind === 'deliver') {
    picked(client.transport.pending, step.pick)?.deliver()
  } else if (step.kind === 'drop') {
    picked(client.transport.pending, step.pick)?.drop()
  } else if (step.kind === 'replay') {
    picked(client.transport.replayable, step.pick)?.deliver()
  } else if (step.kind === 'break') {
    client.transport.breakSockets()
  } else if (step.kind === 'pull') {
    client.run(() => client.app.websocket.pullScope(scope))
  } else if (step.kind === 'crash') {
    await client.crash({ settle: false })
  } else if (step.kind === 'crashSoon') {
    client.armCrash(step.after)
  } else if (step.kind === 'converge') {
    await converge(client, world)
  } else {
    await change(client, world, step)
  }
  await client.transport.quiet()
  if (client.struck) {
    await client.finishCrash()
  }
}

async function deliverAll(client: SimClient) {
  await client.transport.deliverAll()
  if (client.struck) {
    await client.finishCrash()
    await client.transport.deliverAll()
  }
}

// Time passes: the user comes back to the app, which reconnects, and its
// regular pull runs. Once everything on its way has arrived, the device
// holds what the server would send it now, permissions included
async function converge(client: SimClient, world: World) {
  const scope = Scope.workspace(world.workspaceId)
  await deliverAll(client)
  hideAndShow()
  await deliverAll(client)
  client.run(() => client.app.websocket.pullScope(scope))
  await deliverAll(client)
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(
    byKey(await scopeState(world.self, scope))
  )
}

async function checkHistory(steps: Step[]): Promise<void> {
  const world = await setUp()
  const client = await SimClient.start(world.self)
  for (const step of steps) {
    debug(`step ${JSON.stringify(step)}`)
    await run(client, world, step)
  }
  client.disarm()
  await converge(client, world)
}

describe('permissions under generated role and membership changes', () => {
  it(
    '[SYNC-G-702 property] holds the permissions the server gives now once caught up, whatever roles and members changed and whatever the network lost',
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
