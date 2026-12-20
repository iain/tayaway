// A device away for any number of days, past the change log's retention
// and the session's lifetime, against the real server: what it queued
// before and while away reaches the server once, and it ends holding what
// the server holds (SYNC-G-803).
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import { SimClient } from './client'
import {
  api,
  compactChangeLog,
  scopeState,
  signIn,
  signUp,
  type SimUser,
} from './server'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const RUN_TIMEOUT_MS = 30_000
// How long a session lasts (Session::EXPIRY_DAYS) and the change log keeps
// deletions (Sync::CompactChangeLog::RETENTION)
const SESSION_DAYS = 30
const RETENTION_DAYS = 30

type OfflineEdit =
  { kind: 'create'; name: string } | { kind: 'rename'; name: string }

const nameArb = fc.constantFrom('Tent', 'Stove', 'Pegs 😀', 'Lamp')

const editArb: fc.Arbitrary<OfflineEdit> = fc.oneof(
  fc.record({ kind: fc.constant('create' as const), name: nameArb }),
  fc.record({ kind: fc.constant('rename' as const), name: nameArb })
)

const absenceArb = fc.record({
  days: fc.oneof(
    fc.integer({ min: 0, max: 400 }),
    fc.constantFrom(
      RETENTION_DAYS - 1,
      RETENTION_DAYS,
      RETENTION_DAYS + 1,
      SESSION_DAYS
    )
  ),
  // Whether the last change before leaving was answered
  answerLost: fc.boolean(),
  edits: fc.array(editArb, { maxLength: 4 }),
})

function lists(objects: PoolObject[]): Map<string, string> {
  return new Map(
    objects
      .filter(
        (object): object is PoolTaskList => object.objectType === 'taskList'
      )
      .map((list) => [list.id, list.name])
  )
}

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

async function createElsewhere(
  user: SimUser,
  workspaceId: string,
  name: string
): Promise<string> {
  const id = crypto.randomUUID()
  await api(user, 'POST', '/task-lists', {
    id,
    name,
    workspace_id: workspaceId,
  })
  return id
}

async function checkAbsence({
  days,
  answerLost,
  edits,
}: {
  days: number
  answerLost: boolean
  edits: OfflineEdit[]
}): Promise<void> {
  const { user, workspaceId } = await signUp()
  const scope = Scope.workspace(workspaceId)
  const kept = await createElsewhere(user, workspaceId, 'Kept')
  const renamed = await createElsewhere(user, workspaceId, 'Renamed')
  const deleted = await createElsewhere(user, workspaceId, 'Deleted')
  const mine = await createElsewhere(user, workspaceId, 'Mine')
  const client = await SimClient.start(user)
  const expected = lists(await scopeState(user, scope))

  // The last change before leaving; its answer may never arrive
  const before = idOfCreate(client, 'Before')
  expected.set(before, 'Before')
  if (answerLost) {
    // The server has answered; the answer is held until the app dies
    await client.transport.quiet()
    await client.crash({ blockWrites: true })
  } else {
    await client.transport.deliverAll()
    await client.crash({ blockWrites: true })
  }
  // Offline from here: each change is queued
  for (const edit of edits) {
    if (edit.kind === 'create') {
      expected.set(idOfCreate(client, edit.name), edit.name)
    } else {
      client.run(
        () => void client.app.taskLists.updateTaskList(mine, edit.name)
      )
      expected.set(mine, edit.name)
    }
    await client.transport.quiet()
  }

  // Away: the user's other device changes things, the nightly prune runs,
  // and past its lifetime the session ends
  await api(user, 'PUT', `/task-lists/${renamed}`, { name: 'Renamed away' })
  expected.set(renamed, 'Renamed away')
  await api(user, 'DELETE', `/task-lists/${deleted}`)
  expected.delete(deleted)
  const made = await createElsewhere(user, workspaceId, 'Made away')
  expected.set(made, 'Made away')
  await compactChangeLog(days)
  if (days >= SESSION_DAYS) {
    const other = await signIn(user)
    await api(other, 'DELETE', '/auth/sessions')
    await client.signInAgain(other.cookie)
  } else {
    await client.crash()
  }
  await client.transport.deliverAll()

  expect(client.app.commandQueue.pendingCount).toBe(0)
  expect(client.app.commandQueue.rejections).toEqual([])
  const server = await scopeState(client.user, scope)
  expect(lists(server)).toEqual(expected)
  expect(lists(server).get(kept)).toBe('Kept')
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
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

describe('a device away for any length of time', () => {
  it(
    '[SYNC-G-803 property] sends what it queued once and holds what the server holds, however long it was away',
    async () => {
      await fc.assert(fc.property(absenceArb, checkAbsence), {
        numRuns: RUNS,
        plugins: [fc.timeout(RUN_TIMEOUT_MS)],
        seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
      })
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
