// An older build's offline session, recorded by record.recorder.ts, picked
// up by the current build after an update (SYNC-G-807). Each fixture's
// world is built on the real server under fresh ids, and every id in the
// fixture is mapped onto it, so a fixture replays any number of times.
import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import type { PoolObject } from '@/types/pool'
import { SimClient } from '../sim/client'
import { api, scopeState, signUp } from '../sim/server'
import type { SimUser } from '../sim/server'
import { loadIndexedDb, memoryStorage } from '../sim/storage'
import type { DatabaseDump } from '../sim/storage'
import { readFileSync } from 'node:fs'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'

type Effect = {
  objectType: string
  id: string
  fields?: Record<string, unknown>
  gone?: true
}

type Fixture = {
  recordedFrom: string
  ids: { user: string; workspace: string; member: string }
  world: (PoolObject & Record<string, unknown>)[]
  effects: Effect[]
  indexedDb: DatabaseDump[]
  localStorage: [string, string][]
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

// The fixture with every id replaced: the given ones as given, any other
// by a fresh id, the same one wherever it occurs
function remapped(fixture: Fixture, given: Map<string, string>): Fixture {
  const ids = new Map(given)
  const text = JSON.stringify(fixture).replace(UUID, (id) => {
    if (!ids.has(id)) {
      ids.set(id, crypto.randomUUID())
    }
    return ids.get(id)!
  })
  return JSON.parse(text) as Fixture
}

// The rows the older build had stored, as the server must already hold them
async function buildWorld(user: SimUser, fixture: Fixture): Promise<void> {
  for (const object of fixture.world) {
    if (object.objectType === 'taskList') {
      await api(user, 'POST', '/task-lists', {
        id: object.id,
        name: object.name,
        workspace_id: object.workspaceId,
      })
    } else if (object.objectType === 'taskItem') {
      await api(user, 'POST', `/task-lists/${object.taskListId}/items`, {
        id: object.id,
        content: object.content,
      })
    } else if (object.objectType === 'event') {
      await api(user, 'POST', '/events', {
        id: object.id,
        name: object.name,
        description: object.description,
        start_date: object.startDate,
        end_date: object.endDate,
        timezone: object.timezone,
        workspace_id: object.workspaceId,
      })
    }
  }
}

// Rows written by older builds of the same protocol lack fields added since
function withoutFields(fixture: Fixture, fields: string[]): Fixture {
  const indexedDb = fixture.indexedDb.map((database) => ({
    ...database,
    stores: database.stores.map((store) => {
      if (
        database.name !== 'tayaway-command-queue' ||
        store.name !== 'commands'
      ) {
        return store
      }
      const values = store.values.map((row) => {
        const kept = { ...(row as Record<string, unknown>) }
        for (const field of fields) {
          delete kept[field]
        }
        return kept
      })
      return { ...store, values }
    }),
  }))
  return { ...fixture, indexedDb }
}

async function upgrade(recorded: Fixture): Promise<void> {
  const { user, workspaceId } = await signUp()
  const scope = Scope.workspace(workspaceId)
  const member = (await scopeState(user, scope)).find(
    (object) => object.objectType === 'member'
  )!
  const fixture = remapped(
    recorded,
    new Map([
      [recorded.ids.user, user.id],
      [recorded.ids.workspace, workspaceId],
      [recorded.ids.member, member.id],
    ])
  )
  await buildWorld(user, fixture)

  const client = await SimClient.startFrom(
    user,
    await loadIndexedDb(fixture.indexedDb),
    memoryStorage(fixture.localStorage)
  )
  await client.transport.deliverAll()

  expect(client.app.commandQueue.rejections).toEqual([])
  expect(client.app.commandQueue.pendingCount).toBe(0)
  const server = await scopeState(user, scope)
  for (const effect of fixture.effects) {
    const object = server.find(
      (held) => held.objectType === effect.objectType && held.id === effect.id
    )
    if (effect.gone) {
      expect(
        object,
        `${effect.objectType} ${effect.id} deleted`
      ).toBeUndefined()
    } else {
      expect(object, `${effect.objectType} ${effect.id}`).toMatchObject(
        effect.fields!
      )
    }
  }
  const byKey = (objects: PoolObject[]) =>
    objects.map((object) => JSON.stringify(object)).sort()
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
}

// Fields StoredCommand marks as absent on rows from before they existed
const LATER_FIELDS = [
  [],
  ['seq'],
  ['protocolVersion'],
  ['seq', 'protocolVersion'],
].map((fields) => ({
  fields,
  missing: fields.join(' and ') || 'nothing',
}))

// Every protocol version the server still accepts, below the current one.
// Runs from frontend/, as every vitest config here does.
function supportedOlderVersions(): number[] {
  const source = readFileSync(
    `${process.cwd()}/../backend/app/client_protocol.rb`,
    'utf8'
  )
  const minimum = Number(/MIN_SUPPORTED_VERSION = (\d+)/.exec(source)![1])
  const versions: number[] = []
  for (let version = minimum; version < PROTOCOL_VERSION; version += 1) {
    versions.push(version)
  }
  return versions
}

const FIXTURES = import.meta.glob<Fixture>('./fixtures/protocol-*.json', {
  eager: true,
  import: 'default',
})

describe.each(supportedOlderVersions())(
  'updating from a protocol %i build',
  (version) => {
    const fixture = FIXTURES[`./fixtures/protocol-${version}.json`]

    it('has a recorded session', () => {
      expect(
        fixture,
        `record one: mise run '//frontend:record-fixture' <ref> protocol-${version}`
      ).toBeDefined()
    })

    it.each(LATER_FIELDS)(
      '[SYNC-G-807] applies every command it queued offline (rows missing $missing)',
      async ({ fields }) => {
        await upgrade(withoutFields(fixture, fields))
      }
    )
  }
)
