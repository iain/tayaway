// Generated histories of one user's device against the real server: the
// user edits task lists while the network delivers, drops and breaks, and
// the app crashes. See doc/sync/test-framework.md.
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import { SimClient } from './client'
import { debug } from './transport'
import { scopeState, signUp } from './server'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
// A run taking longer has hung; fast-check counts that as a failure
const RUN_TIMEOUT_MS = 20_000
const POOL_CACHE = 'tayaway-pool-cache'

type Step =
  | { kind: 'create'; name: string }
  | { kind: 'rename'; pick: number; name: string }
  | { kind: 'delete'; pick: number }
  | { kind: 'deliver'; pick: number }
  | { kind: 'drop'; pick: number }
  | { kind: 'break' }
  | { kind: 'crash' }

// SYNC-G-114: characters that take one to four bytes in UTF-8 and two
// UTF-16 units (the emoji), and a combining mark, so encodings grow
const CHARACTERS = ['a', ' ', 'é', '€', '😀', '́']
// The server's limit on a task list's name, in characters
const NAME_LIMIT = 255
// Base values longer than this many UTF-16 units travel as digests
const LONGEST_BASE_VALUE = 64

function nameOf(min: number, max: number): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...CHARACTERS), { minLength: min, maxLength: max })
    .map((characters) => characters.join(''))
}

// Short names, names around the digest cut-off, and names at the limit
const nameArb = fc
  .oneof(
    nameOf(1, 12),
    nameOf(LONGEST_BASE_VALUE / 2 - 2, LONGEST_BASE_VALUE + 2),
    nameOf(NAME_LIMIT - 3, NAME_LIMIT)
  )
  .filter((name) => name.trim().length > 0)
const pickArb = fc.nat({ max: 20 })

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('create' as const),
      name: nameArb,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('rename' as const),
      pick: pickArb,
      name: nameArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('delete' as const),
      pick: pickArb,
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('deliver' as const),
      pick: pickArb,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('drop' as const), pick: pickArb }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'break' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'crash' as const }) }
)

// The name the server keeps: its routes strip what the user typed
function stored(name: string): string {
  return name.trim()
}

// The task lists the user accepted, by id, with the name they last gave
type Model = Map<string, string>

function taskLists(client: SimClient, workspaceId: string): PoolTaskList[] {
  return client.app.pool
    .getAll('taskList')
    .filter((list) => list.workspaceId === workspaceId)
    .sort((a, b) => a.id.localeCompare(b.id))
}

function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

// User actions run as a tap does: the app takes them at once and settles
// with the server in its own time. An action counts as accepted once it
// shows, which the app does once it has stored the command (SYNC-G-101),
// so the model takes it in after the step settles.
function act(
  client: SimClient,
  workspaceId: string,
  model: Model,
  step: Step
): () => void {
  const app = client.app
  const before = new Set(taskLists(client, workspaceId).map((list) => list.id))
  if (step.kind === 'create') {
    void app.taskLists.createTaskList(step.name)
    return () => {
      const created = taskLists(client, workspaceId).find(
        (list) => !before.has(list.id)
      )
      model.set(created!.id, stored(step.name))
    }
  } else if (step.kind === 'rename') {
    const list = picked(taskLists(client, workspaceId), step.pick)
    if (list) {
      void app.taskLists.updateTaskList(list.id, step.name)
      return () => model.set(list.id, stored(step.name))
    }
  } else if (step.kind === 'delete') {
    const list = picked(taskLists(client, workspaceId), step.pick)
    if (list) {
      void app.taskLists.deleteTaskList(list.id)
      return () => model.delete(list.id)
    }
  }
  return () => {}
}

async function run(
  client: SimClient,
  workspaceId: string,
  model: Model,
  step: Step
): Promise<void> {
  let accept = () => {}
  if (step.kind === 'deliver') {
    picked(client.transport.pending, step.pick)?.deliver()
  } else if (step.kind === 'drop') {
    picked(client.transport.pending, step.pick)?.drop()
  } else if (step.kind === 'break') {
    client.transport.breakSockets()
  } else if (step.kind === 'crash') {
    await client.crash()
  } else {
    accept = client.run(() => act(client, workspaceId, model, step))
  }
  await client.transport.quiet()
  accept()
}

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

describe('generated histories against the real server', () => {
  it(
    '[SYNC-G-101 property] [SYNC-G-114 property] [SYNC-G-315 property] keeps every accepted edit, whatever its size, and loads the same state however it syncs',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(stepArb, { maxLength: 25 }),
          async (steps) => {
            const { user, workspaceId } = await signUp()
            const scope = Scope.workspace(workspaceId)
            const client = await SimClient.start(user)
            const model: Model = new Map()

            for (const step of steps) {
              debug(`step ${JSON.stringify(step)}`)
              await run(client, workspaceId, model, step)
            }

            // SYNC-G-315: from the same server state and the same pending
            // edits, catching up from the stored cursor and loading everything
            // show the same thing. Writes are blocked so the server state holds.
            debug('phase: catch up')
            await client.crash({ blockWrites: true })
            const caughtUp = byKey(client.localState())
            debug('phase: load everything')
            await client.crash({ blockWrites: true, forget: [POOL_CACHE] })
            expect(byKey(client.localState())).toEqual(caughtUp)

            // SYNC-G-101: once the network heals, every accepted edit is on the
            // server, and the client holds what the server holds
            debug('phase: heal')
            await client.crash()
            await client.transport.deliverAll()
            expect(client.app.commandQueue.pendingCount).toBe(0)
            // SYNC-G-114: every edit was valid, whatever its size or encoding
            expect(client.app.commandQueue.rejections).toEqual([])
            const server = await scopeState(user, scope)
            const serverLists = new Map(
              server
                .filter((object) => object.objectType === 'taskList')
                .map((list) => [list.id, (list as PoolTaskList).name])
            )
            expect(serverLists).toEqual(model)
            expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(
              byKey(server)
            )
          }
        ),
        {
          numRuns: RUNS,
          timeout: RUN_TIMEOUT_MS,
          seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
          path: process.env.SIM_PATH,
          endOnFailure: process.env.SIM_SHRINK === '0',
        }
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
