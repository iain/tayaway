// Command queues as every earlier schema of the queue's database left
// them, holding commands written by builds of every protocol version, and
// the current build starting from them against the real server, crashing
// anywhere in that first start (SYNC-G-807).
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolTaskList } from '@/types/pool'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { SimClient } from './client'
import { api, scopeState, signUp } from './server'
import type { SimUser } from './server'
import { loadIndexedDb, memoryStorage } from './storage'
import type { StoreShape } from './storage'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
const RUN_TIMEOUT_MS = 20_000
const COMMAND_QUEUE = 'tayaway-command-queue'
// Rows from before Sync Engine v2 carry no mutation numbers
const OLDEST_SENDABLE = 3

function store(name: string, indexes: string[], values: unknown[] = []) {
  return {
    name,
    keyPath: name === 'meta' ? 'key' : 'id',
    autoIncrement: false,
    indexes: indexes.map((index) => ({
      name: index,
      keyPath: index,
      unique: false,
      multiEntry: false,
    })),
    keys: [],
    values,
  } satisfies StoreShape
}

// The queue's stores as each schema version made them (the history of
// commandDb.ts's upgrade function)
function storesAt(schema: number, commands: unknown[]): StoreShape[] {
  if (schema === 1) {
    return [store('commands', ['status', 'createdAt'], commands)]
  } else if (schema === 2) {
    return [store('commands', ['createdAt'], commands)]
  } else if (schema === 3) {
    return [store('commands', ['createdAt', 'workspaceId'], commands)]
  } else if (schema === 4) {
    return [store('commands', ['workspaceId'], commands)]
  } else if (schema === 5) {
    return [store('commands', ['workspaceId'], commands), store('meta', [])]
  } else {
    return [
      store('commands', ['workspaceId'], commands),
      store('meta', []),
      store('rejections', []),
    ]
  }
}

type Row = {
  kind: 'create' | 'rename'
  name: string
  // The PROTOCOL_VERSION of the build that wrote it; absent on the oldest
  protocolVersion: number | undefined
  seq: boolean
  workspaceId: boolean
  optimistic: boolean
}

const rowArb: fc.Arbitrary<Row> = fc.record({
  kind: fc.constantFrom('create' as const, 'rename' as const),
  name: fc.constantFrom('Tent', 'Stove', 'Gâteau 😀'),
  protocolVersion: fc.option(fc.integer({ min: 0, max: PROTOCOL_VERSION }), {
    nil: undefined,
  }),
  seq: fc.boolean(),
  workspaceId: fc.boolean(),
  optimistic: fc.boolean(),
})

const caseArb = fc.record({
  schema: fc.integer({ min: 1, max: 6 }),
  rows: fc.array(rowArb, { minLength: 1, maxLength: 5 }),
  crashAfter: fc.option(fc.nat({ max: 10 }), { nil: null }),
})

type Command = {
  id: string
  method: 'POST' | 'PUT'
  path: string
  body: Record<string, unknown>
  createdAt: number
  status?: 'pending'
  protocolVersion?: number
  seq?: number
  workspaceId?: string
  optimistic?: unknown
}

// The row as the build that wrote it stored it, with the fields of its time
function commandOf(
  row: Row,
  index: number,
  schema: number,
  workspaceId: string,
  existingId: string
): Command {
  const id = crypto.randomUUID()
  const createdAt = Date.now() - 60_000 + index
  let command: Command
  if (row.kind === 'create') {
    const listId = crypto.randomUUID()
    command = {
      id,
      method: 'POST',
      path: '/task-lists',
      body: { id: listId, name: row.name, workspace_id: workspaceId },
      createdAt,
    }
    if (row.optimistic) {
      command.optimistic = {
        kind: 'create',
        objectType: 'taskList',
        objectId: listId,
      }
    }
  } else {
    command = {
      id,
      method: 'PUT',
      path: `/task-lists/${existingId}`,
      body: { name: row.name },
      createdAt,
    }
  }
  if (schema === 1) {
    command.status = 'pending'
  }
  if (row.protocolVersion !== undefined) {
    command.protocolVersion = row.protocolVersion
  }
  if (row.seq) {
    command.seq = index + 1
  }
  if (row.workspaceId) {
    command.workspaceId = workspaceId
  }
  return command
}

function sendable(command: Command): boolean {
  return (command.protocolVersion ?? 0) >= OLDEST_SENDABLE
}

async function lists(user: SimUser, workspaceId: string) {
  const objects = await scopeState(user, Scope.workspace(workspaceId))
  return objects.filter(
    (object): object is PoolTaskList => object.objectType === 'taskList'
  )
}

async function checkUpgrade({
  schema,
  rows,
  crashAfter,
}: {
  schema: number
  rows: Row[]
  crashAfter: number | null
}): Promise<void> {
  const { user, workspaceId } = await signUp()
  const existingId = crypto.randomUUID()
  await api(user, 'POST', '/task-lists', {
    id: existingId,
    name: 'Existing',
    workspace_id: workspaceId,
  })
  const commands = rows.map((row, index) =>
    commandOf(row, index, schema, workspaceId, existingId)
  )
  const indexedDb = await loadIndexedDb([
    {
      name: COMMAND_QUEUE,
      version: schema,
      stores: storesAt(schema, commands),
    },
  ])
  const storage = memoryStorage([
    ['tayaway_last_user_id', user.id],
    ['current_workspace_id', workspaceId],
  ])

  const client = await SimClient.startFrom(user, indexedDb, storage, crashAfter)
  if (client.struck) {
    await client.finishCrash()
  }
  client.disarm()
  await client.transport.deliverAll()

  // Every command is sent or reported, and nothing else is reported
  expect(client.app.commandQueue.pendingCount).toBe(0)
  expect(
    client.app.commandQueue.rejections.map((rejection) => rejection.id).sort()
  ).toEqual(
    commands
      .filter((command) => !sendable(command))
      .map((command) => command.id)
      .sort()
  )
  // What was sent took effect, in queue order; nothing reported did
  const sent = commands.filter(sendable)
  const created = sent
    .filter((command) => command.method === 'POST')
    .map((command) => [command.body.id, command.body.name])
  const renames = sent.filter((command) => command.method === 'PUT')
  let existingName = 'Existing'
  if (renames.length > 0) {
    existingName = renames[renames.length - 1]!.body.name as string
  }
  const onServer = await lists(user, workspaceId)
  expect(new Map(onServer.map((list) => [list.id, list.name]))).toEqual(
    new Map([[existingId, existingName], ...created] as [string, string][])
  )
}

describe('command queues left by older builds', () => {
  it(
    '[SYNC-G-807 property] sends or reports every command any older schema and protocol left, wherever the first start crashes',
    async () => {
      await fc.assert(fc.property(caseArb, checkUpgrade), {
        numRuns: RUNS,
        plugins: [fc.timeout(RUN_TIMEOUT_MS)],
        seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
      })
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
