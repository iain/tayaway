import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import * as fc from 'fast-check'
import * as poolDb from './poolDb'
import { Scope } from './scope'
import type { ObjectType, PoolObject } from '@/types/pool'

const SCOPES = [
  Scope.personal(),
  Scope.workspace('a'),
  Scope.workspace('ab'),
  Scope.workspace('b'),
]
const TYPES: ObjectType[] = ['taskList', 'event']

interface Model {
  // Scopes that were stored, without which their changes aren't
  stored: Set<Scope>
  objects: Map<string, PoolObject>
  cursors: Map<Scope, poolDb.StoredCursor>
  syncedAt: Map<Scope, string>
}

function emptyModel(): Model {
  return {
    stored: new Set(),
    objects: new Map(),
    cursors: new Map(),
    syncedAt: new Map(),
  }
}

function dropServerData(model: Model) {
  model.stored.clear()
  model.objects.clear()
  model.cursors.clear()
  model.syncedAt.clear()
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
    syncedAt: model.syncedAt,
    cursors: model.cursors,
  })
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
        (model) => {
          if (model.stored.has(scope)) {
            objects.forEach((o) => model.objects.set(keyOf(scope, o), o))
          }
        },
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
    .tuple(scopeArb, fc.array(objectArb, { maxLength: 3 }), timeArb, cursorArb)
    .map(([scope, objects, syncedAt, cursor]) =>
      command(
        `replaceScope(${scope}, ${JSON.stringify(objects)}, ${syncedAt}, ${JSON.stringify(cursor)})`,
        (model) => {
          model.stored.add(scope)
          dropScope(model, scope)
          objects.forEach((o) => model.objects.set(keyOf(scope, o), o))
          if (syncedAt) model.syncedAt.set(scope, syncedAt)
          if (cursor) {
            model.cursors.set(scope, cursor)
          } else {
            model.cursors.delete(scope)
          }
        },
        () => poolDb.replaceScope(scope, objects, syncedAt, cursor)
      )
    ),
  fc.tuple(scopeArb, fc.constantFrom('t1', 't2')).map(([scope, time]) =>
    command(
      `syncedAt(${scope}, ${time})`,
      (model) => {
        if (model.stored.has(scope)) model.syncedAt.set(scope, time)
      },
      () => poolDb.writeObjects([], [{ scope, syncedAt: time }])
    )
  ),
  fc.constant(null).map(() =>
    command(
      'clearAll()',
      (model) => {
        dropServerData(model)
      },
      () => poolDb.clearAll()
    )
  ),
  scopeArb.map((scope) =>
    command(
      `clearScope(${scope})`,
      (model) => {
        model.stored.delete(scope)
        dropScope(model, scope)
        model.cursors.delete(scope)
        model.syncedAt.delete(scope)
      },
      () => poolDb.clearScope(scope)
    )
  ),
  fc
    .tuple(scopeArb, fc.string({ minLength: 1, maxLength: 4 }))
    .map(([scope, cursor]) =>
      command(
        `cursor(${scope}, ${cursor})`,
        (model) => {
          if (model.stored.has(scope)) {
            model.cursors.set(scope, { serverScope: 's', cursor })
          }
        },
        () =>
          poolDb.writeObjects(
            [],
            [{ scope, cursor: { serverScope: 's', cursor } }]
          )
      )
    ),
]

describe('poolDb against a model', () => {
  beforeEach(async () => {
    await poolDb.clearAll()
  })

  it('stores what the model says, after any sequence of writes', async () => {
    await fc.assert(
      fc.property(fc.commands(commands, { maxCommands: 15 }), async (cmds) => {
        await poolDb.clearAll()
        await fc.asyncModelRun(() => ({ model: emptyModel(), real: {} }), cmds)
      }),
      { numRuns: 100 }
    )
  }, 30_000)
})
