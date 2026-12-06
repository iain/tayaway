import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import fc from 'fast-check'
import * as poolDb from './poolDb'
import { Scope } from './scope'
import type { ObjectType, PoolObject } from '@/types/pool'

const SCOPES = [Scope.personal(), Scope.workspace('a'), Scope.workspace('b')]
const TYPES: ObjectType[] = ['taskList', 'event']

interface Model {
  objects: Map<string, PoolObject>
  cursors: Map<Scope, poolDb.StoredCursor>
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
  const { cursors } = await poolDb.loadMeta()
  expect(cursors).toEqual(model.cursors)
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
        () => poolDb.saveObjects(scope, objects)
      )
    ),
  fc.tuple(scopeArb, objectArb).map(([scope, o]) =>
    command(
      `remove(${scope}, ${o.objectType}:${o.id})`,
      (model) => model.objects.delete(keyOf(scope, o)),
      () =>
        poolDb.removeObjects(scope, [{ objectType: o.objectType, id: o.id }])
    )
  ),
  fc
    .tuple(scopeArb, fc.array(objectArb, { maxLength: 3 }), cursorArb)
    .map(([scope, objects, cursor]) =>
      command(
        `replaceScope(${scope}, ${JSON.stringify(objects)}, ${JSON.stringify(cursor)})`,
        (model) => {
          dropScope(model, scope)
          objects.forEach((o) => model.objects.set(keyOf(scope, o), o))
          if (cursor) {
            model.cursors.set(scope, cursor)
          } else {
            model.cursors.delete(scope)
          }
        },
        () => poolDb.replaceScope(scope, objects, undefined, undefined, cursor)
      )
    ),
  scopeArb.map((scope) =>
    command(
      `clearScope(${scope})`,
      (model) => {
        dropScope(model, scope)
        model.cursors.delete(scope)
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
            () => ({
              model: { objects: new Map(), cursors: new Map() },
              real: {},
            }),
            cmds
          )
        }
      ),
      { numRuns: 100 }
    )
  })
})
