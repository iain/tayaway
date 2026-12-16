// An older build's offline session, recorded by record.recorder.ts, picked
// up by the current build after an update (SYNC-G-807). Each fixture's
// world is built on the real server under fresh ids, and every id in the
// fixture is mapped onto it, so a fixture replays any number of times.
import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import type { PoolObject } from '@/types/pool'
import { SimClient } from '../sim/client'
import { api, scopeState, signUp, SIM_SERVER } from '../sim/server'
import { realFetch } from '../sim/setup'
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
  // What the build sent when it came back online without updating
  requests: {
    method: string
    path: string
    headers: Record<string, string>
    body: string | null
  }[]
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

// The fixture with the given ids replaced
function renamed(fixture: Fixture, ids: Map<string, string>): Fixture {
  const text = JSON.stringify(fixture).replace(UUID, (id) => ids.get(id) ?? id)
  return JSON.parse(text) as Fixture
}

function worldObject(fixture: Fixture, id: unknown) {
  return fixture.world.find((object) => object.id === id)!
}

// The rows the older build had stored, as the server must already hold
// them. Returns the ids the server made in place of the fixture's, for
// the objects whose routes take none.
async function buildWorld(
  user: SimUser,
  fixture: Fixture,
  scope: Scope
): Promise<Map<string, string>> {
  const madeByServer = new Map<string, string>()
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
    } else if (object.objectType === 'datePoll') {
      await api(user, 'POST', `/events/${object.eventId}/poll`, {
        deadline: object.deadline,
      })
      const made = (await scopeState(user, scope)).find(
        (held) =>
          held.objectType === 'datePoll' &&
          (held as { eventId?: string }).eventId === object.eventId
      )!
      madeByServer.set(object.id, made.id)
    } else if (object.objectType === 'dateRange') {
      const poll = worldObject(fixture, object.datePollId)
      await api(user, 'POST', `/events/${poll.eventId}/poll/date-ranges`, {
        id: object.id,
        start_date: object.startDate,
        end_date: object.endDate,
      })
    } else if (object.objectType === 'vote') {
      const range = worldObject(fixture, object.dateRangeId)
      const poll = worldObject(fixture, range.datePollId)
      await api(user, 'POST', `/events/${poll.eventId}/votes`, {
        id: object.id,
        date_range_id: object.dateRangeId,
        response: object.response,
      })
    } else if (object.objectType === 'choreRoster') {
      await api(user, 'POST', '/chore-rosters', {
        id: object.id,
        event_id: object.eventId,
      })
    } else if (object.objectType === 'chore') {
      await api(user, 'POST', `/chore-rosters/${object.choreRosterId}/chores`, {
        id: object.id,
        name: object.name,
        people_per_day: object.peoplePerDay,
      })
    }
  }
  return madeByServer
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

// A fresh user with the fixture's world on the server, and the fixture
// mapped onto them
async function prepare(recorded: Fixture) {
  const { user, workspaceId } = await signUp()
  const scope = Scope.workspace(workspaceId)
  const member = (await scopeState(user, scope)).find(
    (object) => object.objectType === 'member'
  )!
  const fresh = remapped(
    recorded,
    new Map([
      [recorded.ids.user, user.id],
      [recorded.ids.workspace, workspaceId],
      [recorded.ids.member, member.id],
    ])
  )
  const fixture = renamed(fresh, await buildWorld(user, fresh, scope))
  return { user, scope, fixture }
}

function expectEffects(server: PoolObject[], effects: Effect[]): void {
  for (const effect of effects) {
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
}

// The current build picks up what the older one queued (SYNC-G-807)
async function upgrade(recorded: Fixture): Promise<void> {
  const { user, scope, fixture } = await prepare(recorded)

  const client = await SimClient.startFrom(
    user,
    await loadIndexedDb(fixture.indexedDb),
    memoryStorage(fixture.localStorage)
  )
  await client.transport.deliverAll()

  expect(
    client.app.commandQueue.rejections.map(
      (rejection) =>
        `${rejection.method} ${rejection.path}: ${rejection.reason}`
    )
  ).toEqual([])
  expect(client.app.commandQueue.pendingCount).toBe(0)
  const server = await scopeState(user, scope)
  expectEffects(server, fixture.effects)
  const byKey = (objects: PoolObject[]) =>
    objects.map((object) => JSON.stringify(object)).sort()
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
  // Each response is filed where the server put its objects (SYNC-G-315).
  // The pool keeps one copy of an object in several scopes, so this
  // compares what the checksum does: which objects, at which version.
  const versions = (objects: PoolObject[]) =>
    objects
      .map((object) => `${object.objectType}:${object.id}:${object.updatedAt}`)
      .sort()
  expect(versions(client.app.pool.serverObjectsIn(Scope.personal()))).toEqual(
    versions(await scopeState(user, `user:${user.id}`))
  )
}

// The older build itself sends its queue to the current server, as it
// does when it comes back online before updating (SYNC-G-802): every
// request takes effect as the build meant it, or the server tells it to
// update before applying any
async function sendFromOlderBuild(recorded: Fixture): Promise<void> {
  const { user, scope, fixture } = await prepare(recorded)

  const answers: string[] = []
  for (const request of fixture.requests) {
    const response = await realFetch(`${SIM_SERVER}${request.path}`, {
      method: request.method,
      headers: { ...request.headers, Cookie: user.cookie },
      body: request.body,
    })
    answers.push(`${response.status} ${request.method} ${request.path}`)
  }

  if (answers[0]!.startsWith('426 ')) {
    expect(answers.filter((answer) => !answer.startsWith('426 '))).toEqual([])
  } else {
    expect(answers.filter((answer) => !answer.startsWith('2'))).toEqual([])
    expectEffects(await scopeState(user, scope), fixture.effects)
  }
}

// The current build starts from what a build before Sync Engine v2 left:
// its cache is rebuilt from the server, and every command it queued is
// reported instead of sent, since nothing tells the server whether one
// already reached it (SYNC-G-807)
async function cleanUpAfter(recorded: Fixture): Promise<void> {
  const { user, scope, fixture } = await prepare(recorded)
  const before = await scopeState(user, scope)
  const queued = fixture.indexedDb
    .find((database) => database.name === 'tayaway-command-queue')!
    .stores.find((store) => store.name === 'commands')!.values as {
    id: string
  }[]

  const client = await SimClient.startFrom(
    user,
    await loadIndexedDb(fixture.indexedDb),
    memoryStorage(fixture.localStorage)
  )
  await client.transport.deliverAll()

  expect(client.app.commandQueue.pendingCount).toBe(0)
  expect(
    client.app.commandQueue.rejections.map((rejection) => rejection.id).sort()
  ).toEqual(queued.map((command) => command.id).sort())
  const server = await scopeState(user, scope)
  const byKey = (objects: PoolObject[]) =>
    objects.map((object) => JSON.stringify(object)).sort()
  expect(byKey(server)).toEqual(byKey(before))
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
}

// The older build itself is told to update before anything it sends
// takes effect (SYNC-G-802)
async function refuseOlderBuild(recorded: Fixture): Promise<void> {
  const { user, scope, fixture } = await prepare(recorded)
  const before = await scopeState(user, scope)

  for (const request of fixture.requests) {
    const response = await realFetch(`${SIM_SERVER}${request.path}`, {
      method: request.method,
      headers: { ...request.headers, Cookie: user.cookie },
      body: request.body,
    })
    expect(response.status, `${request.method} ${request.path}`).toBe(426)
  }
  expect(await scopeState(user, scope)).toEqual(before)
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
function minimumSupportedVersion(): number {
  const source = readFileSync(
    `${process.cwd()}/../backend/app/client_protocol.rb`,
    'utf8'
  )
  return Number(/MIN_SUPPORTED_VERSION = (\d+)/.exec(source)![1])
}

function supportedOlderVersions(): number[] {
  const minimum = minimumSupportedVersion()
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

    it('[SYNC-G-802] applies every request it sends before updating, or is told to update', async () => {
      await sendFromOlderBuild(fixture)
    })

    it.each(LATER_FIELDS)(
      '[SYNC-G-807] applies every command it queued offline (rows missing $missing)',
      async ({ fields }) => {
        await upgrade(withoutFields(fixture, fields))
      }
    )
  }
)

// Builds from before Sync Engine v2, which the launch retired at once
const RETIRED_FIXTURES = Object.entries(FIXTURES).filter(([path]) => {
  const version = Number(/protocol-(\d+)\.json$/.exec(path)![1])
  return version < minimumSupportedVersion()
})

describe.each(RETIRED_FIXTURES)(
  'updating from the build in %s',
  (_path, fixture) => {
    it('[SYNC-G-802] is told to update before any request it sends applies', async () => {
      await refuseOlderBuild(fixture)
    })

    it('[SYNC-G-807] rebuilds its cache and reports every command it queued', async () => {
      await cleanUpAfter(fixture)
    })
  }
)
