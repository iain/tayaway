// The same history twice against the real server, once as it happens and
// once with resets in it, by the user or an operator, while changes are
// queued: both end in the same server state with the same rejections
// (SYNC-G-808).
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolTaskList } from '@/types/pool'
import { SimClient } from './client'
import { api, forceReset, scopeState, signUp, type SimUser } from './server'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const RUN_TIMEOUT_MS = 30_000

// A list is named by the order it was created in, so both runs mean the
// same list whatever ids it got
type Step =
  | { kind: 'create'; name: string }
  | { kind: 'rename'; pick: number; name: string }
  | { kind: 'delete'; pick: number }
  // The user's other device deletes a list at once, whatever is queued
  | { kind: 'deleteElsewhere'; pick: number }
  // Everything on its way arrives
  | { kind: 'sync' }

type Reset = 'none' | 'repair' | 'forceReset'

const nameArb = fc.constantFrom('Tent', 'Stove', 'Pegs 😀', 'Lamp')
const pickArb = fc.nat({ max: 6 })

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
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('deleteElsewhere' as const),
      pick: pickArb,
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'sync' as const }) }
)

// Each step, and the reset that follows it in the second run
const historyArb = fc.array(
  fc.tuple(
    stepArb,
    fc.constantFrom<Reset>('none', 'none', 'repair', 'forceReset')
  ),
  { minLength: 1, maxLength: 12 }
)

type Outcome = {
  lists: [number, string][]
  rejections: string[]
}

function picked(created: string[], pick: number): string | undefined {
  if (created.length === 0) {
    return undefined
  }
  return created[pick % created.length]
}

// The id of the list a tap creates
function idOfCreate(client: SimClient, name: string): string {
  const draw = crypto.randomUUID.bind(crypto)
  let drawn = ''
  crypto.randomUUID = () => {
    const id = draw()
    if (drawn === '') {
      drawn = id
    }
    return id
  }
  try {
    client.run(() => void client.app.taskLists.createTaskList(name))
  } finally {
    crypto.randomUUID = draw
  }
  return drawn
}

// How long the app may take to show a tap: it shows one once it has stored
// its command, which under load takes a while
const TAP_SHOWN_MS = 1_000

function listShown(client: SimClient, id: string): PoolTaskList | undefined {
  const lists = client.app.pool.getAll('taskList') as PoolTaskList[]
  return lists.find((list) => list.id === id)
}

// Waits until the tap shows, or long enough that it never will (an edit of
// a list the app no longer has)
async function taken(shown: () => boolean): Promise<void> {
  const started = Date.now()
  while (!shown() && Date.now() - started < TAP_SHOWN_MS) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function step(
  client: SimClient,
  user: SimUser,
  created: string[],
  current: Step
): Promise<void> {
  const app = client.app
  if (current.kind === 'create') {
    const id = idOfCreate(client, current.name)
    created.push(id)
    await taken(() => listShown(client, id) !== undefined)
  } else if (current.kind === 'rename') {
    const id = picked(created, current.pick)
    if (id) {
      client.run(() => {
        app.taskLists.updateTaskList(id, current.name).catch(() => {})
      })
      await taken(() => listShown(client, id)?.name === current.name)
    }
  } else if (current.kind === 'delete') {
    const id = picked(created, current.pick)
    if (id) {
      client.run(() => {
        app.taskLists.deleteTaskList(id).catch(() => {})
      })
      await taken(() => listShown(client, id) === undefined)
    }
  } else if (current.kind === 'deleteElsewhere') {
    const id = picked(created, current.pick)
    if (id) {
      // Refused when the server doesn't have the list yet
      await api(user, 'DELETE', `/task-lists/${id}`).catch(() => {})
      client.transport.expectPush()
    }
  } else {
    await client.transport.deliverAll()
  }
  await client.transport.quiet()
}

async function reset(client: SimClient, user: SimUser, kind: Reset) {
  if (kind === 'repair') {
    void client.run(() => client.app.syncStatus.repair())
  } else if (kind === 'forceReset') {
    await forceReset(user)
  }
  await client.transport.quiet()
}

async function outcomeOf(
  history: [Step, Reset][],
  withResets: boolean
): Promise<Outcome> {
  const { user, workspaceId } = await signUp()
  const client = await SimClient.start(user)
  const created: string[] = []
  for (const [current, after] of history) {
    await step(client, user, created, current)
    if (withResets) {
      await reset(client, user, after)
    }
  }
  await client.transport.deliverAll()
  expect(client.app.commandQueue.pendingCount).toBe(0)

  const indexOf = (text: string) =>
    created.reduce(
      (named, id, index) => named.replaceAll(id, `list ${index}`),
      text
    )
  const server = await scopeState(user, Scope.workspace(workspaceId))
  const lists = server
    .filter(
      (object): object is PoolTaskList => object.objectType === 'taskList'
    )
    .map((list): [number, string] => [created.indexOf(list.id), list.name])
    .sort((a, b) => a[0] - b[0])
  const rejections = client.app.commandQueue.rejections
    .map((rejection) =>
      indexOf(`${rejection.method} ${rejection.path} ${rejection.reason}`)
    )
    .sort()
  return { lists, rejections }
}

describe('resets in a history', () => {
  it(
    '[SYNC-G-808 property] [SYNC-G-801 property] reach the server state and rejections the same history reaches without them',
    async () => {
      await fc.assert(
        fc.property(historyArb, async (history) => {
          const plain = await outcomeOf(history, false)
          const reset = await outcomeOf(history, true)
          expect(reset).toEqual(plain)
        }),
        {
          numRuns: RUNS,
          plugins: [fc.timeout(RUN_TIMEOUT_MS)],
          seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
        }
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
