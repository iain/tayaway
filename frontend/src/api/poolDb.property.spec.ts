import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import fc from 'fast-check'
import * as poolDb from './poolDb'
import { Scope } from './scope'
import type { ObjectType, PendingUpdate, PoolObject } from '@/types/pool'

const SCOPES = [Scope.personal(), Scope.workspace('a'), Scope.workspace('b')]
const TYPES: ObjectType[] = ['taskList', 'event']

interface Model {
  objects: Map<string, PoolObject>
  cursors: Map<Scope, poolDb.StoredCursor>
  syncedAt: Map<Scope, string>
  fullSyncedAt: Map<Scope, string>
  pending: Map<string, PendingUpdate[]>
  cacheVersion: number | null
}

function emptyModel(): Model {
  return {
    objects: new Map(),
    cursors: new Map(),
    syncedAt: new Map(),
    fullSyncedAt: new Map(),
    pending: new Map(),
    cacheVersion: null,
  }
}

function dropServerData(model: Model) {
  model.objects.clear()
  model.cursors.clear()
  model.syncedAt.clear()
  model.fullSyncedAt.clear()
}

const keyOf = (scope: Scope, o: { objectType: string; id: string }) =>
  `${scope}|${o.objectType}|${o.id}`

const objectArb = fc.record({
  objectType: fc.constantFrom(...TYPES),
  id: fc.constantFrom('1', '2', '3'),
  name: fc.string({ maxLength: 5 }),
}) as fc.Arbitrary<PoolObject>
const scopeArb = fc.constantFrom(...SCOPES)
const cursorArb = fc.option(
  fc.record({
    serverScope: fc.constant('s'),
    cursor: fc.string({ minLength: 1, maxLength: 4 }),
  }),
  { nil: undefined }
)
const timeArb = fc.option(fc.constantFrom('t1', 't2', 't3'), { nil: undefined })
const pendingArb = fc
  .uniqueArray(fc.constantFrom('event:1', 'event:2', 'taskList:3'), {
    maxLength: 3,
  })
  .map(
    (keys) =>
      new Map<string, PendingUpdate[]>(
        keys.map((key) => {
          const [objectType, objectId] = key.split(':') as [ObjectType, string]
          const update = {
            id: `p-${key}`,
            objectType,
            objectId,
            changes: {},
            timestamp: 1,
          }
          return [key, [update]]
        })
      )
  )

type Command = fc.AsyncCommand<Model, object>

function command(
  label: string,
  apply: (model: Model) => void,
  run: () => Promise<void>
): Command {
  return {
    check: () => true,
    async run(model) {
      await run()
      apply(model)
      await expectStoredToMatch(model)
    },
    toString: () => label,
  }
}

async function expectStoredToMatch(model: Model) {
  for (const scope of SCOPES) {
    for (const type of TYPES) {
      const stored = await poolDb.loadObjectsByType(scope, type)
      const expected = [...model.objects.entries()]
        .filter(([key]) => key.startsWith(`${scope}|${type}|`))
        .map(([, object]) => object)
      expect(sortById(stored)).toEqual(sortById(expected))
    }
  }
  expect(await poolDb.loadMeta()).toEqual({
    cacheVersion: model.cacheVersion,
    syncedAt: model.syncedAt,
    fullSyncedAt: model.fullSyncedAt,
    cursors: model.cursors,
  })
  expect(await poolDb.loadPendingUpdatesFromDb()).toEqual(model.pending)
}

function sortById(objects: PoolObject[]) {
  return [...objects].sort((a, b) => a.id.localeCompare(b.id))
}

function dropScope(model: Model, scope: Scope) {
  for (const key of [...model.objects.keys()]) {
    if (key.startsWith(`${scope}|`)) model.objects.delete(key)
  }
}

const commands = [
  fc
    .tuple(scopeArb, fc.array(objectArb, { maxLength: 3 }))
    .map(([scope, objects]) =>
      command(
        `save(${scope}, ${JSON.stringify(objects)})`,
        (model) =>
          objects.forEach((o) => model.objects.set(keyOf(scope, o), o)),
        () =>
          poolDb.writeObjects(
            objects.map((object) => ({ kind: 'put', scope, object }))
          )
      )
    ),
  fc.tuple(scopeArb, objectArb).map(([scope, o]) =>
    command(
      `remove(${scope}, ${o.objectType}:${o.id})`,
      (model) => model.objects.delete(keyOf(scope, o)),
      () =>
        poolDb.writeObjects([
          { kind: 'delete', scope, objectType: o.objectType, id: o.id },
        ])
    )
  ),
  fc
    .tuple(
      scopeArb,
      fc.array(objectArb, { maxLength: 3 }),
      timeArb,
      timeArb,
      cursorArb
    )
    .map(([scope, objects, syncedAt, fullSyncedAt, cursor]) =>
      command(
        `replaceScope(${scope}, ${JSON.stringify(objects)}, ${syncedAt}, ${fullSyncedAt}, ${JSON.stringify(cursor)})`,
        (model) => {
          dropScope(model, scope)
          objects.forEach((o) => model.objects.set(keyOf(scope, o), o))
          model.cacheVersion = poolDb.CACHE_VERSION
          if (syncedAt) model.syncedAt.set(scope, syncedAt)
          if (fullSyncedAt) model.fullSyncedAt.set(scope, fullSyncedAt)
          if (cursor) {
            model.cursors.set(scope, cursor)
          } else {
            model.cursors.delete(scope)
          }
        },
        () =>
          poolDb.replaceScope(scope, objects, syncedAt, fullSyncedAt, cursor)
      )
    ),
  fc.tuple(scopeArb, fc.constantFrom('t1', 't2')).map(([scope, time]) =>
    command(
      `saveSyncedAt(${scope}, ${time})`,
      (model) => model.syncedAt.set(scope, time),
      () => poolDb.saveSyncedAt(scope, time)
    )
  ),
  pendingArb.map((pending) =>
    command(
      `savePendingUpdates(${JSON.stringify([...pending.keys()])})`,
      (model) => {
        model.pending = pending
      },
      () => poolDb.savePendingUpdates(pending)
    )
  ),
  fc.constant(null).map(() =>
    command(
      'clearServerData()',
      (model) => {
        dropServerData(model)
        model.cacheVersion = poolDb.CACHE_VERSION
      },
      () => poolDb.clearServerData()
    )
  ),
  fc.constant(null).map(() =>
    command(
      'clearAll()',
      (model) => {
        dropServerData(model)
        model.pending = new Map()
        model.cacheVersion = null
      },
      () => poolDb.clearAll()
    )
  ),
  scopeArb.map((scope) =>
    command(
      `clearScope(${scope})`,
      (model) => {
        dropScope(model, scope)
        model.cursors.delete(scope)
        model.syncedAt.delete(scope)
        model.fullSyncedAt.delete(scope)
      },
      () => poolDb.clearScope(scope)
    )
  ),
  fc
    .tuple(scopeArb, fc.string({ minLength: 1, maxLength: 4 }))
    .map(([scope, cursor]) =>
      command(
        `saveCursor(${scope}, ${cursor})`,
        (model) => model.cursors.set(scope, { serverScope: 's', cursor }),
        () => poolDb.saveCursor(scope, 's', cursor)
      )
    ),
]

describe('poolDb against a model', () => {
  beforeEach(async () => {
    await poolDb.clearAll()
  })

  it('stores what the model says, after any sequence of writes', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.commands(commands, { maxCommands: 15 }),
        async (cmds) => {
          await poolDb.clearAll()
          await fc.asyncModelRun(
            () => ({ model: emptyModel(), real: {} }),
            cmds
          )
        }
      ),
      { numRuns: 100 }
    )
  })
})
