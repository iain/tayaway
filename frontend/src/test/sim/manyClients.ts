// Histories of several clients editing the task lists of one workspace at
// once, each with its own network, crashing on its own: the steps, what the
// users accepted, and healing afterwards. See devices.sim.ts and
// tabs.sim.ts.
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import type { StoredCommand } from '@/api/commandDb'
import { SimClient } from './client'
import { debug } from './transport'

// How long the app may take to show an edit once the network is quiet
const EDIT_SHOWN_MS = 1_000

type OneStep =
  | { kind: 'create'; on: number; name: string }
  | { kind: 'rename'; on: number; pick: number; name: string }
  | { kind: 'delete'; on: number; pick: number }
  | { kind: 'deliver'; on: number; pick: number }
  | { kind: 'drop'; on: number; pick: number }
  | { kind: 'break'; on: number }
  | { kind: 'pull'; on: number }
  | { kind: 'hide'; on: number }
  | { kind: 'crash'; on: number }
  // A crash just before the device's IndexedDB transaction but `after`
  | { kind: 'crashSoon'; on: number; after: number }

export type Step =
  | OneStep
  // Edits and events on several clients with no time between them, so the
  // work one starts (a send, a drain) is still running when the next comes
  | { kind: 'together'; steps: OneStep[] }

const pickArb = fc.nat({ max: 20 })
const nameArb = fc.constantFrom('Tent', 'Stove', 'Pegs 😀', 'Lamp', 'é€')

// Steps on any of `clients` clients
export function stepArb(clients: number): fc.Arbitrary<Step> {
  const one = oneStepArb(clients)
  return fc.oneof(
    { weight: 8, arbitrary: one },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('together' as const),
        steps: fc.array(one, { minLength: 2, maxLength: 3 }),
      }),
    }
  )
}

function oneStepArb(clients: number): fc.Arbitrary<OneStep> {
  const onArb = fc.nat({ max: clients - 1 })
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant('create' as const),
        on: onArb,
        name: nameArb,
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('rename' as const),
        on: onArb,
        pick: pickArb,
        name: nameArb,
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('delete' as const),
        on: onArb,
        pick: pickArb,
      }),
    },
    {
      weight: 5,
      arbitrary: fc.record({
        kind: fc.constant('deliver' as const),
        on: onArb,
        pick: pickArb,
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('drop' as const),
        on: onArb,
        pick: pickArb,
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({ kind: fc.constant('break' as const), on: onArb }),
    },
    {
      weight: 1,
      arbitrary: fc.record({ kind: fc.constant('pull' as const), on: onArb }),
    },
    {
      weight: 1,
      arbitrary: fc.record({ kind: fc.constant('hide' as const), on: onArb }),
    },
    {
      weight: 1,
      arbitrary: fc.record({ kind: fc.constant('crash' as const), on: onArb }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('crashSoon' as const),
        on: onArb,
        after: fc.nat({ max: 4 }),
      }),
    }
  )
}

// What the clients' users accepted: every list created, the names each
// list was given, and the lists deleted
export type Model = {
  created: Set<string>
  names: Map<string, Set<string>>
  deleted: Set<string>
}

type Edit = {
  shownIn(lists: PoolTaskList[]): boolean
  carriedBy(commands: StoredCommand[]): boolean
  accept(): void
}

export function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

export function listsIn(
  objects: PoolObject[],
  workspaceId: string
): PoolTaskList[] {
  return objects
    .filter(
      (object): object is PoolTaskList => object.objectType === 'taskList'
    )
    .filter((list) => list.workspaceId === workspaceId)
    .sort((a, b) => a.id.localeCompare(b.id))
}

function bodyOf(command: StoredCommand): { id?: string; name?: string } {
  return (command.body ?? {}) as { id?: string; name?: string }
}

export function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

// Without the permissions, which are each viewer's own
export function withoutPermissions(objects: PoolObject[]): string[] {
  return byKey(objects.map((object) => ({ ...object, permissions: undefined })))
}

// The id the app gives what `fn` creates: the first it draws
function idDrawnBy(fn: () => void): string {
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
    fn()
  } finally {
    crypto.randomUUID = draw
  }
  return drawn
}

function tap(action: () => Promise<unknown>): void {
  action().catch(() => {})
}

function nameOf(model: Model, id: string, name: string): void {
  const names = model.names.get(id) ?? new Set<string>()
  names.add(name)
  model.names.set(id, names)
}

function act(
  client: SimClient,
  model: Model,
  workspaceId: string,
  step: OneStep
): Edit | null {
  const app = client.app
  const lists = listsIn(app.pool.getAll('taskList'), workspaceId)
  if (step.kind === 'create') {
    const id = idDrawnBy(() =>
      tap(() => app.taskLists.createTaskList(step.name))
    )
    return {
      shownIn: (shown) => shown.some((list) => list.id === id),
      carriedBy: (commands) =>
        commands.some((command) => bodyOf(command).id === id),
      accept: () => {
        model.created.add(id)
        nameOf(model, id, step.name)
      },
    }
  } else if (step.kind === 'rename') {
    const list = picked(lists, step.pick)
    if (list) {
      tap(() => app.taskLists.updateTaskList(list.id, step.name))
      return {
        shownIn: (shown) =>
          shown.find((candidate) => candidate.id === list.id)?.name ===
          step.name,
        carriedBy: (commands) =>
          commands.some(
            (command) =>
              command.path === `/task-lists/${list.id}` &&
              bodyOf(command).name === step.name
          ),
        accept: () => nameOf(model, list.id, step.name),
      }
    }
  } else if (step.kind === 'delete') {
    const list = picked(lists, step.pick)
    if (list) {
      tap(() => app.taskLists.deleteTaskList(list.id))
      return {
        shownIn: (shown) =>
          !shown.some((candidate) => candidate.id === list.id),
        carriedBy: (commands) =>
          commands.some(
            (command) =>
              command.method === 'DELETE' &&
              command.path === `/task-lists/${list.id}`
          ),
        accept: () => model.deleted.add(list.id),
      }
    }
  }
  return null
}

async function until(done: () => boolean): Promise<void> {
  const started = Date.now()
  while (!done() && Date.now() - started < EDIT_SHOWN_MS) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// A step on one client, or several at once
export async function run(
  clients: SimClient[],
  model: Model,
  workspaceId: string,
  step: Step
): Promise<void> {
  if (step.kind === 'together') {
    let begun: Begun[] = []
    for (const one of step.steps) {
      const client = clients[one.on]
      // A crash that struck since cut short the edits begun on it before
      if (client.struck) {
        await finish(client, one.on, editsOn(begun, client), workspaceId)
        begun = begun.filter((earlier) => earlier.client !== client)
      }
      begun.push(await begin(clients, model, workspaceId, one))
    }
    for (const client of new Set(begun.map((one) => one.client))) {
      const on = clients.indexOf(client)
      await finish(client, on, editsOn(begun, client), workspaceId)
    }
  } else {
    const { client, on, edit } = await begin(clients, model, workspaceId, step)
    await finish(
      client,
      on,
      editsOn([{ client, on, edit }], client),
      workspaceId
    )
  }
}

type Begun = { client: SimClient; on: number; edit: Edit | null }

function editsOn(begun: Begun[], client: SimClient): Edit[] {
  return begun
    .filter((one) => one.client === client)
    .flatMap((one) => (one.edit ? [one.edit] : []))
}

async function begin(
  clients: SimClient[],
  model: Model,
  workspaceId: string,
  step: OneStep
): Promise<Begun> {
  const client = clients[step.on]
  const scope = Scope.workspace(workspaceId)
  let edit: Edit | null = null
  // A crash armed earlier may have struck while another client acted
  if (client.struck) {
    await client.finishCrash()
  }
  if (step.kind === 'deliver') {
    picked(client.transport.pending, step.pick)?.deliver()
  } else if (step.kind === 'drop') {
    picked(client.transport.pending, step.pick)?.drop()
  } else if (step.kind === 'break') {
    client.transport.breakSockets()
  } else if (step.kind === 'pull') {
    client.run(() => client.app.websocket.pullScope(scope))
  } else if (step.kind === 'hide') {
    client.hideAndShow()
  } else if (step.kind === 'crash') {
    await client.crash({ settle: false })
  } else if (step.kind === 'crashSoon') {
    client.armCrash(step.after)
  } else {
    edit = client.run(() => act(client, model, workspaceId, step))
  }
  return { client, on: step.on, edit }
}

// Waits for the client to go quiet and show the edits begun on it, and
// takes them in, as far as a crash that struck lets it: a crash cuts short
// every edit begun on the client before it struck, whichever step it
// struck in
async function finish(
  client: SimClient,
  on: number,
  edits: Edit[],
  workspaceId: string
): Promise<void> {
  await client.transport.quiet()
  await until(
    () =>
      client.struck ||
      edits.every((edit) =>
        edit.shownIn(listsIn(client.app.pool.getAll('taskList'), workspaceId))
      )
  )
  if (client.struck) {
    debug(`crash struck on ${on}`)
    const strike = await client.finishCrash()
    for (const edit of edits) {
      const shownThen = edit.shownIn(listsIn(strike.shown, workspaceId))
      if (shownThen || edit.carriedBy(strike.commands)) {
        edit.accept()
      }
    }
  } else {
    for (const edit of edits) {
      edit.accept()
    }
  }
}

// The network heals and time passes: every client comes back to the app,
// which reconnects, sends what it holds and pulls, until nothing is left to
// send or to learn. No client starts again, which would load everything
// from scratch and hide what live sync missed.
export async function heal(clients: SimClient[], scope: string): Promise<void> {
  for (const client of clients) {
    client.disarm()
  }
  for (let round = 0; round < 3; round += 1) {
    for (const client of clients) {
      if (client.struck) {
        await client.finishCrash()
      }
      await client.transport.deliverAll()
      client.hideAndShow()
      await client.transport.deliverAll()
      void client.run(() => client.app.commandQueue.processQueue())
      await client.transport.deliverAll()
      client.run(() => client.app.websocket.pullScope(scope))
      await client.transport.deliverAll()
    }
  }
}
