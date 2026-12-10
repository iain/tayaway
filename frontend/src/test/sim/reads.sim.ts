// Generated histories of what one device reads while the user's other
// device creates, renames and deletes task lists: live updates delivered,
// delivered again later and lost with their socket, extra pulls overlapping them,
// reconnects, and crashes that start the app again from what it stored.
// After every step the server state the device holds never goes back to
// before a change it held (SYNC-G-308), whatever is delivered again; in the
// end it holds the server's state (SYNC-G-312). With the device's copy
// corrupted besides, a check against the server repairs it (SYNC-G-313).
// See doc/sync/test-framework.md.
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import { SimClient } from './client'
import { debug } from './transport'
import { api, scopeState, signUp } from './server'
import type { SimUser } from './server'
import { hideAndShow } from './setup'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const POOL_CACHE = 'tayaway-pool-cache'
const RUN_TIMEOUT_MS = 20_000
const RUN_OPTIONS = {
  numRuns: RUNS,
  timeout: RUN_TIMEOUT_MS,
  seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
  path: process.env.SIM_PATH,
  endOnFailure: process.env.SIM_SHRINK === '0',
}

type Event =
  | { kind: 'deliver'; pick: number }
  | { kind: 'replay'; pick: number }
  | { kind: 'drop'; pick: number }
  | { kind: 'break' }
  | { kind: 'pull' }
  | { kind: 'hide' }

type Write =
  | { kind: 'create' }
  | { kind: 'rename'; pick: number }
  | { kind: 'delete'; pick: number }

type Step =
  | Event
  | { kind: 'together'; events: Event[] }
  | { kind: 'write'; write: Write }
  | { kind: 'crash' }
  | { kind: 'crashSoon'; after: number }
  // Starts again from nothing stored, leaving the parts of its first load
  // to arrive among the other device's writes
  | { kind: 'reload' }

const pickArb = fc.nat({ max: 20 })

const eventArb: fc.Arbitrary<Event> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('deliver' as const),
      pick: pickArb,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('replay' as const),
      pick: pickArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('drop' as const), pick: pickArb }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'break' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'pull' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'hide' as const }) }
)

const writeArb: fc.Arbitrary<Write> = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ kind: 'create' as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('rename' as const),
      pick: pickArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('delete' as const),
      pick: pickArb,
    }),
  }
)

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 8, arbitrary: eventArb },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('together' as const),
      events: fc.array(eventArb, { minLength: 2, maxLength: 3 }),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('write' as const),
      write: writeArb,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'crash' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'reload' as const }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('crashSoon' as const),
      after: fc.nat({ max: 4 }),
    }),
  }
)

// A list's first version arrives again after its second: generated
// histories rarely line that up, so every run starts with it. The pool keeps
// only newer versions and the client drops a message that doesn't follow on
// from its cursor; either alone keeps the second version
const STALE_REPLAY: Step[] = [
  { kind: 'write', write: { kind: 'create' } },
  { kind: 'deliver', pick: 0 },
  { kind: 'write', write: { kind: 'rename', pick: 0 } },
  { kind: 'deliver', pick: 0 },
  { kind: 'replay', pick: 0 },
  { kind: 'replay', pick: 1 },
  { kind: 'replay', pick: 2 },
  { kind: 'replay', pick: 3 },
]

// What can make the device's copy differ from the server's without the
// server knowing: a list altered, lost or made up in its pool, as a bug, a
// storage fault or a botched migration might
const CORRUPTIONS = ['alter', 'lose', 'invent'] as const
type Corruption = { kind: (typeof CORRUPTIONS)[number]; pick: number }

type DivergentStep =
  | Step
  | { kind: 'corrupt'; corruption: Corruption }
  // A check started amid everything else, so what is lost, delivered again
  // or cut off by a crash includes the check and the reset it starts
  | { kind: 'verify' }

const divergentStepArb: fc.Arbitrary<DivergentStep> = fc.oneof(
  { weight: 6, arbitrary: stepArb },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('corrupt' as const),
      corruption: fc.record({
        kind: fc.constantFrom(...CORRUPTIONS),
        pick: pickArb,
      }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'verify' as const }) }
)

// A later version of a list replaces an altered copy, and a later message
// brings back a lost one, so in generated histories a corruption often
// mends itself before any check. Every run starts with each kind done once
// everything has arrived.
function settledThenCorrupted(kind: Corruption['kind']): DivergentStep[] {
  return [
    { kind: 'write', write: { kind: 'create' } },
    { kind: 'deliver', pick: 0 },
    { kind: 'deliver', pick: 0 },
    { kind: 'deliver', pick: 0 },
    { kind: 'deliver', pick: 0 },
    { kind: 'corrupt', corruption: { kind, pick: 0 } },
  ]
}

function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

// The server's history of each task list: every name it had, in order,
// each name used once, so a name says which version of the list it is
class ServerHistory {
  readonly names = new Map<string, string[]>()
  readonly deleted = new Set<string>()
  private written = 0

  live(): string[] {
    return [...this.names.keys()].filter((id) => !this.deleted.has(id))
  }

  nextName(): string {
    this.written += 1
    return `Other ${this.written}`
  }

  version(id: string, name: string): number {
    return this.names.get(id)?.indexOf(name) ?? -1
  }
}

// The user's other device, writing to the server directly, past the
// device under test, whose transport only learns of it from the push
async function write(
  client: SimClient,
  workspaceId: string,
  history: ServerHistory,
  step: Write
): Promise<void> {
  const user = client.user
  if (step.kind === 'create') {
    const id = crypto.randomUUID()
    const name = history.nextName()
    await api(user, 'POST', '/task-lists', {
      id,
      name,
      workspace_id: workspaceId,
    })
    history.names.set(id, [name])
    client.transport.expectPush()
  } else if (step.kind === 'rename') {
    const id = picked(history.live(), step.pick)
    if (id) {
      const name = history.nextName()
      await api(user, 'PUT', `/task-lists/${id}`, { name })
      history.names.get(id)!.push(name)
      client.transport.expectPush()
    }
  } else {
    const id = picked(history.live(), step.pick)
    if (id) {
      await api(user, 'DELETE', `/task-lists/${id}`)
      history.deleted.add(id)
      client.transport.expectPush()
    }
  }
}

function happen(client: SimClient, workspaceId: string, event: Event): void {
  if (event.kind === 'deliver') {
    picked(client.transport.pending, event.pick)?.deliver()
  } else if (event.kind === 'replay') {
    picked(client.transport.replayable, event.pick)?.deliver()
  } else if (event.kind === 'drop') {
    picked(client.transport.pending, event.pick)?.drop()
  } else if (event.kind === 'break') {
    client.transport.breakSockets()
  } else if (event.kind === 'pull') {
    client.run(() =>
      client.app.websocket.pullScope(Scope.workspace(workspaceId))
    )
  } else {
    hideAndShow()
  }
}

async function runStep(
  client: SimClient,
  workspaceId: string,
  history: ServerHistory,
  step: Step
): Promise<void> {
  if (step.kind === 'together') {
    for (const event of step.events) {
      happen(client, workspaceId, event)
    }
  } else if (step.kind === 'write') {
    await write(client, workspaceId, history, step.write)
  } else if (step.kind === 'crash') {
    await client.crash()
  } else if (step.kind === 'reload') {
    await client.crash({ forget: [POOL_CACHE], settle: false })
  } else if (step.kind === 'crashSoon') {
    client.armCrash(step.after)
  } else {
    happen(client, workspaceId, step)
  }
  await client.transport.quiet()
  if (client.struck) {
    await client.finishCrash()
    await client.transport.quiet()
  }
}

// Changes the device's server copy of a list behind the sync engine's back
function corrupt(
  client: SimClient,
  scope: Scope,
  corruption: Corruption
): void {
  const list = picked(listsHeld(client, scope), corruption.pick)
  if (list) {
    client.run(() => {
      const pool = client.app.pool
      if (corruption.kind === 'alter') {
        pool.set({ ...list, name: `${list.name} (corrupted)` }, { scope })
      } else if (corruption.kind === 'lose') {
        pool.remove('taskList', list.id)
      } else {
        pool.set(
          { ...list, id: crypto.randomUUID(), name: 'Made up' },
          { scope }
        )
      }
    })
  }
}

function listsHeld(client: SimClient, scope: Scope): PoolTaskList[] {
  return client.app.pool
    .serverObjectsIn(scope)
    .filter(
      (object): object is PoolTaskList => object.objectType === 'taskList'
    )
}

// The newest version of each list the device has held, or 'gone' once it
// held the list's deletion
type Held = Map<string, number | 'gone'>

// Held state moves only forward: a list's version never drops, a list
// never disappears before the server deletes it and never comes back
// after; and the device holds only versions the server had
function expectForward(
  client: SimClient,
  scope: Scope,
  history: ServerHistory,
  held: Held
): void {
  const now = listsHeld(client, scope)
  for (const list of now) {
    const version = history.version(list.id, list.name)
    const before = held.get(list.id)
    expect(
      version,
      `${list.id} holds a name it never had`
    ).toBeGreaterThanOrEqual(0)
    expect(before, `${list.id} came back after its deletion`).not.toBe('gone')
    if (typeof before === 'number') {
      expect(version, `${list.id} went back a version`).toBeGreaterThanOrEqual(
        before
      )
    }
    held.set(list.id, version)
  }
  const present = new Set(now.map((list) => list.id))
  for (const [id, before] of held) {
    if (before !== 'gone' && !present.has(id)) {
      expect(
        history.deleted.has(id),
        `${id} disappeared before its deletion`
      ).toBe(true)
      held.set(id, 'gone')
    }
  }
}

// Delivers everything, a socket's close included, so a lost connection is
// known before the user comes back; restarts if an armed crash struck
async function settleNetwork(client: SimClient): Promise<void> {
  await client.transport.deliverAll()
  if (client.struck) {
    await client.finishCrash()
    await client.transport.deliverAll()
  }
}

// The user comes back to the app once the network has settled, with any
// crash still armed disarmed, so it can't strike in the middle of the checks
async function comeBack(client: SimClient): Promise<void> {
  await settleNetwork(client)
  client.disarm()
  hideAndShow()
  await settleNetwork(client)
}

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

async function expectServerState(
  client: SimClient,
  user: SimUser,
  scope: Scope
): Promise<void> {
  const server = await scopeState(user, scope)
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
}

describe('generated reads against the real server', () => {
  it(
    '[SYNC-G-302 property] [SYNC-G-303 property] [SYNC-G-308 property] [SYNC-G-312 property] never shows older server state than it has shown, nor a deleted list again, whatever arrives again or late, and closes every gap',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(stepArb, { maxLength: 25 }),
          async (steps) => {
            const { user, workspaceId } = await signUp()
            const scope = Scope.workspace(workspaceId)
            const client = await SimClient.start(user)
            const history = new ServerHistory()
            const held: Held = new Map()

            for (const step of steps) {
              debug(`step ${JSON.stringify(step)}`)
              await runStep(client, workspaceId, history, step)
              if (step.kind === 'reload') {
                held.clear()
              }
              expectForward(client, scope, history, held)
            }

            // Coming back to the app catches up on whatever was lost
            debug('phase: catch up')
            await comeBack(client)
            expectForward(client, scope, history, held)
            await expectServerState(client, user, scope)

            // and live updates flow again
            debug('phase: live')
            await write(client, workspaceId, history, { kind: 'create' })
            await client.transport.quiet()
            await client.transport.deliverAll()
            expectForward(client, scope, history, held)
            await expectServerState(client, user, scope)
          }
        ),
        { ...RUN_OPTIONS, examples: [[STALE_REPLAY]] }
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )

  it(
    "[SYNC-G-313 property] [SYNC-G-319 property] finds any way its copy came to differ from the server's and repairs it, and finds none where there is none",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(divergentStepArb, { maxLength: 25 }),
          async (steps) => {
            const { user, workspaceId } = await signUp()
            const scope = Scope.workspace(workspaceId)
            const client = await SimClient.start(user)
            const history = new ServerHistory()

            for (const step of steps) {
              debug(`step ${JSON.stringify(step)}`)
              if (step.kind === 'corrupt') {
                corrupt(client, scope, step.corruption)
              } else if (step.kind === 'verify') {
                client.run(() => void client.app.websocket.verifyWorkspace())
              } else {
                await runStep(client, workspaceId, history, step)
              }
            }

            debug('phase: check')
            await comeBack(client)
            client.run(() => client.app.websocket.verifyWorkspace())
            await settleNetwork(client)
            await expectServerState(client, user, scope)
            if (!steps.some((step) => step.kind === 'corrupt')) {
              expect(
                client
                  .reports()
                  .filter((report) => report.kind === 'divergence')
              ).toEqual([])
            }
          }
        ),
        {
          ...RUN_OPTIONS,
          examples: CORRUPTIONS.map((kind) => [settledThenCorrupted(kind)]),
        }
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
