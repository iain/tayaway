// Generated histories of one user's device against the real server: the
// user edits task lists and leaves and returns to the app while the network
// delivers, drops and breaks, extra pulls overlap, and the app crashes,
// when quiet or just before any IndexedDB transaction.
// See doc/sync/test-framework.md.
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import type { StoredCommand } from '@/api/commandDb'
import { SimClient } from './client'
import { debug } from './transport'
import type { Delivery } from './transport'
import {
  api,
  forceReset,
  scopeState,
  signIn,
  signUp,
  type SimUser,
} from './server'
import { hideAndShow } from './setup'

const RUNS = Number(process.env.SIM_RUNS ?? 15)
// A run taking longer has hung; fast-check counts that as a failure
const RUN_TIMEOUT_MS = 20_000
const POOL_CACHE = 'tayaway-pool-cache'
// How long the app may take to take something in once the network is quiet
const EDIT_SHOWN_MS = 1_000

// What the network and the app's own triggers do, which may happen at once
type Event =
  | { kind: 'deliver'; pick: number }
  | { kind: 'drop'; pick: number }
  | { kind: 'break' }
  // SYNC-G-320: another pull of the workspace while others may be in
  // flight, as a late confirmation starts
  | { kind: 'pull' }
  // The user leaves the app, which flushes the cache, and comes back, which
  // pulls or reconnects
  | { kind: 'hide' }
  // SYNC-G-801, SYNC-G-804: the user reloads everything from the server,
  // whatever is queued or on its way, and may again before it is done
  | { kind: 'repair' }

type Step =
  | { kind: 'create'; name: string }
  | { kind: 'rename'; pick: number; name: string }
  | { kind: 'delete'; pick: number }
  // SYNC-G-303: another device deletes a list the server has, straight
  // away, whatever this one has queued for it
  | { kind: 'deleteElsewhere'; pick: number }
  // SYNC-G-101, SYNC-G-108: the session ends on the server (revoked from
  // another device), and later the user signs in again, as the same user
  | { kind: 'expire' }
  | { kind: 'signInAgain' }
  | Event
  // SYNC-G-320: events with no time between them, so the work one starts
  // (a flush, a pull) is still running when the next comes
  | { kind: 'together'; events: Event[] }
  | { kind: 'crash' }
  // SYNC-G-320: the user leaves while the sync messages on their way are
  // applied, so the cache flush overlaps them, and the app dies once that
  // flush is done but before the next
  | { kind: 'leaveAndCrash' }
  // Arms a crash that strikes just before the app's next IndexedDB
  // transaction but `after`, in whatever step that comes
  | { kind: 'crashSoon'; after: number }
  // Crashes, and arms a crash for the start that follows, while it starts
  | { kind: 'crashWhileStarting'; after: number }
  // SYNC-G-801, SYNC-G-805: an operator makes every client of the user
  // reset on its next sync
  | { kind: 'forceReset' }

// SYNC-G-114: characters that take one to four bytes in UTF-8 and two
// UTF-16 units (the emoji), and a combining mark, so encodings grow
const CHARACTERS = ['a', ' ', 'é', '€', '😀', '́']
// The server's limit on a task list's name, in characters
const NAME_LIMIT = 255
// Base values over 128 bytes once URL-encoded travel as digests; these
// characters take 1 to 12 bytes each, so names of 4 to 40 cross it
const AROUND_THE_CUT_OFF = { min: 4, max: 40 }

function nameOf(min: number, max: number): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...CHARACTERS), { minLength: min, maxLength: max })
    .map((characters) => characters.join(''))
}

// Short names, names around the digest cut-off, and names at the limit
const nameArb = fc
  .oneof(
    nameOf(1, 12),
    nameOf(AROUND_THE_CUT_OFF.min, AROUND_THE_CUT_OFF.max),
    nameOf(NAME_LIMIT - 3, NAME_LIMIT)
  )
  .filter((name) => name.trim().length > 0)
const pickArb = fc.nat({ max: 20 })

const eventArb: fc.Arbitrary<Event> = fc.oneof(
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
  { weight: 2, arbitrary: fc.constant({ kind: 'pull' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'hide' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'repair' as const }) }
)

const editArb: fc.Arbitrary<Step> = fc.oneof(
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
  }
)

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: editArb },
  { weight: 9, arbitrary: eventArb },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('together' as const),
      events: fc.array(eventArb, { minLength: 2, maxLength: 3 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('deleteElsewhere' as const),
      pick: pickArb,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'expire' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'signInAgain' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'crash' as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('crashSoon' as const),
      // A tap or a response begins only a few transactions
      after: fc.nat({ max: 4 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('crashWhileStarting' as const),
      after: fc.nat({ max: 12 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'forceReset' as const }) }
)

// The name the server keeps: its routes strip what the user typed
function stored(name: string): string {
  return name.trim()
}

// The task lists the user accepted, by id, with the name they last gave
type Model = Map<string, string>

// The user's other device, the lists it deleted, and whether it ended
// this device's session; its own session is the one to sign in again with
type Elsewhere = {
  user: SimUser
  workspaceId: string
  gone: Set<string>
  expired: boolean
}

// A state without the lists deleted elsewhere: until this device pulls,
// it rightly still shows them, and an edit of one may be refused
function withoutGone(model: Model, elsewhere: Elsewhere): Model {
  return new Map([...model].filter(([id]) => !elsewhere.gone.has(id)))
}

async function expire(elsewhere: Elsewhere): Promise<void> {
  const fresh = await signIn(elsewhere.user)
  await api(fresh, 'DELETE', '/auth/sessions')
  elsewhere.user = fresh
  elsewhere.expired = true
}

async function signInAgain(
  client: SimClient,
  elsewhere: Elsewhere
): Promise<void> {
  await client.signInAgain(elsewhere.user.cookie)
  elsewhere.expired = false
}

async function deleteElsewhere(
  client: SimClient,
  elsewhere: Elsewhere,
  pick: number
) {
  const { user, workspaceId, gone } = elsewhere
  const onServer = listsIn(
    await scopeState(user, Scope.workspace(workspaceId)),
    workspaceId
  )
  const list = picked(onServer, pick)
  if (list) {
    await api(user, 'DELETE', `/task-lists/${list.id}`)
    gone.add(list.id)
    // Its poke is on its way to this device
    client.transport.expectPush()
  }
}

function listsIn(objects: PoolObject[], workspaceId: string): PoolTaskList[] {
  return objects
    .filter(
      (object): object is PoolTaskList => object.objectType === 'taskList'
    )
    .filter((list) => list.workspaceId === workspaceId)
    .sort((a, b) => a.id.localeCompare(b.id))
}

function taskLists(client: SimClient, workspaceId: string): PoolTaskList[] {
  return listsIn(client.app.pool.getAll('taskList'), workspaceId)
}

function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

function bodyOf(command: StoredCommand): { id?: string; name?: string } {
  return (command.body ?? {}) as { id?: string; name?: string }
}

// The id the app gives what `fn` creates: the first it draws, before its
// first await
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

// One edit as the user made it: whether a state shows it, whether a stored
// command carries it, and how the model takes it in
type Edit = {
  shownIn(lists: PoolTaskList[]): boolean
  carriedBy(commands: StoredCommand[]): boolean
  accept(): void
  // Checks how the stored command records the edit
  recordedIn?(commands: StoredCommand[]): void
}

// A tap's promise, which the app's components catch: the store shows a
// refusal itself
function tap(action: () => Promise<unknown>): void {
  action().catch(() => {})
}

// User actions run as a tap does: the app takes them at once and settles
// with the server in its own time
function act(
  client: SimClient,
  model: Model,
  workspaceId: string,
  step: Step
): Edit | null {
  const app = client.app
  if (step.kind === 'create') {
    const id = idDrawnBy(() =>
      tap(() => app.taskLists.createTaskList(step.name))
    )
    return {
      shownIn: (lists) => lists.some((list) => list.id === id),
      carriedBy: (commands) =>
        commands.some(
          (command) => command.method === 'POST' && bodyOf(command).id === id
        ),
      accept: () => model.set(id, stored(step.name)),
    }
  } else if (step.kind === 'rename') {
    const list = picked(taskLists(client, workspaceId), step.pick)
    if (list) {
      const seen = list.name
      tap(() => app.taskLists.updateTaskList(list.id, step.name))
      return {
        shownIn: (lists) =>
          lists.find((shown) => shown.id === list.id)?.name === step.name,
        carriedBy: (commands) =>
          commands.some(
            (command) =>
              command.method === 'PUT' &&
              command.path === `/task-lists/${list.id}` &&
              bodyOf(command).name === step.name
          ),
        accept: () => model.set(list.id, stored(step.name)),
        // SYNC-G-408: as a named intent, with the name the user saw
        recordedIn: (commands) => {
          const command = commands.find(
            (candidate) =>
              candidate.path === `/task-lists/${list.id}` &&
              bodyOf(candidate).name === step.name
          )
          expect(command?.optimistic).toMatchObject({
            kind: 'update',
            intent: { name: 'taskList.update', args: { name: step.name } },
            base: { name: seen },
          })
        },
      }
    }
  } else if (step.kind === 'delete') {
    const list = picked(taskLists(client, workspaceId), step.pick)
    if (list) {
      tap(() => app.taskLists.deleteTaskList(list.id))
      return {
        shownIn: (lists) => !lists.some((shown) => shown.id === list.id),
        carriedBy: (commands) =>
          commands.some(
            (command) =>
              command.method === 'DELETE' &&
              command.path === `/task-lists/${list.id}`
          ),
        accept: () => model.delete(list.id),
      }
    }
  }
  return null
}

function isEvent(step: Step): step is Event {
  return ['deliver', 'drop', 'break', 'pull', 'hide', 'repair'].includes(
    step.kind
  )
}

function happen(client: SimClient, workspaceId: string, event: Event): void {
  if (event.kind === 'deliver') {
    picked(client.transport.pending, event.pick)?.deliver()
  } else if (event.kind === 'drop') {
    picked(client.transport.pending, event.pick)?.drop()
  } else if (event.kind === 'break') {
    client.transport.breakSockets()
  } else if (event.kind === 'pull') {
    client.run(() =>
      client.app.websocket.pullScope(Scope.workspace(workspaceId))
    )
  } else if (event.kind === 'repair') {
    if (client.app.auth.isAuthenticated) {
      void client.run(() => client.app.syncStatus.repair())
    }
  } else {
    hideAndShow()
  }
}

// An edit counts as accepted once it shows, which the app does only once it
// has stored the command (SYNC-G-101). Where a crash struck in the middle
// of a step, its edit is accepted if it showed then, and may land if it was
// stored; the final check holds the app to whatever was accepted.
async function run(
  client: SimClient,
  elsewhere: Elsewhere,
  model: Model,
  step: Step
): Promise<void> {
  const workspaceId = elsewhere.workspaceId
  let edit: Edit | null = null
  if (step.kind === 'deleteElsewhere') {
    await deleteElsewhere(client, elsewhere, step.pick)
  } else if (step.kind === 'expire') {
    if (!elsewhere.expired) {
      await expire(elsewhere)
    }
  } else if (step.kind === 'signInAgain') {
    if (elsewhere.expired) {
      await signInAgain(client, elsewhere)
    }
  } else if (step.kind === 'together') {
    for (const event of step.events) {
      happen(client, workspaceId, event)
    }
  } else if (isEvent(step)) {
    happen(client, workspaceId, step)
  } else if (step.kind === 'crash') {
    const converged =
      client.transport.pending.length === 0 &&
      client.app.commandQueue.pendingCount === 0
    const before = byKey(client.localState())
    await client.crash()
    if (elsewhere.expired && !client.app.auth.isAuthenticated) {
      // SYNC-G-106: it found its session ended, so it clears what it held,
      // which goes on for a moment after it shows the user signed out
      await until(() => client.localState().length === 0)
      expect(client.localState()).toEqual([])
    } else if (converged) {
      // SYNC-G-305: reloading an app that has converged shows the same
      expect(byKey(client.localState())).toEqual(before)
    }
  } else if (step.kind === 'leaveAndCrash') {
    hideAndShow()
    const messages = client.transport.pending.filter((delivery) =>
      delivery.label.startsWith('socket message')
    )
    for (const delivery of messages) {
      delivery.deliver()
    }
    // Long enough for the flush to finish, not for the next one to start
    await client.transport.quiet()
    await client.crash()
  } else if (step.kind === 'crashSoon') {
    client.armCrash(step.after)
  } else if (step.kind === 'crashWhileStarting') {
    await client.crash({ crashAfter: step.after })
  } else if (step.kind === 'forceReset') {
    await forceReset(elsewhere.user)
  } else if (client.app.auth.isAuthenticated) {
    // Until the app finds the session ended, the user edits on; once it
    // has, they are on the login page and edit nothing
    edit = client.run(() => act(client, model, workspaceId, step))
  }
  await client.transport.quiet()
  if (edit) {
    await taken(client, workspaceId, edit)
  }
  if (edit?.recordedIn && !client.struck) {
    edit.recordedIn(await client.storedCommands())
  }
  await settle(client, workspaceId, edit)
}

// The network going quiet doesn't mean the app has stored the edit: under
// load that can take a few milliseconds more. Waits until it shows or an
// armed crash strikes, or long enough that the check after the step fails.
async function taken(
  client: SimClient,
  workspaceId: string,
  edit: Edit
): Promise<void> {
  await until(
    () => client.struck || edit.shownIn(taskLists(client, workspaceId))
  )
}

// Waits until `done` holds, for at most EDIT_SHOWN_MS
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  const started = Date.now()
  while (!(await done()) && Date.now() - started < EDIT_SHOWN_MS) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// The server's answer to a request the app is about to send, held back
async function answerTo(client: SimClient, label: string): Promise<Delivery> {
  const find = () =>
    client.transport.pending.find((delivery) => delivery.label === label)
  await until(() => find() !== undefined)
  const answer = find()
  expect(answer?.label).toBe(label)
  return answer!
}

// Restarts the app if an armed crash struck, and takes in the step's edit
async function settle(
  client: SimClient,
  workspaceId: string,
  edit: Edit | null
): Promise<void> {
  if (client.struck) {
    debug('crash struck')
    const strike = await client.finishCrash()
    const shown = edit?.shownIn(listsIn(strike.shown, workspaceId)) ?? false
    if (shown || edit?.carriedBy(strike.commands)) {
      edit!.accept()
    }
    await client.transport.quiet()
  } else {
    edit?.accept()
  }
}

// SYNC-G-806: whatever happened, the snapshot for a bug report lists
// every change the queue holds and none of the names the user typed. Only
// names with a character JSON can't otherwise hold are looked for: a short
// ASCII one could be part of an id.
async function checkDiagnostics(
  client: SimClient,
  model: Model
): Promise<void> {
  const snapshot = client.app.syncStatus.diagnostics()
  const pending = snapshot.pending as { id: string }[]
  const stored = await client.storedCommands()
  expect(pending.map((command) => command.id).sort()).toEqual(
    stored.map((command) => command.id).sort()
  )
  const text = JSON.stringify(snapshot)
  const typed = [...model.values()].filter((name) => /[^\x00-\x7f]/.test(name))
  expect(typed.filter((name) => text.includes(name))).toEqual([])
}

function byKey(objects: PoolObject[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

// The names the user sees, as the server keeps them
function shown(client: SimClient, workspaceId: string): Model {
  return new Map(
    taskLists(client, workspaceId).map((list) => [list.id, stored(list.name)])
  )
}

// Runs the steps, checking after each, then checks that catching up and
// loading everything agree and that the healed client holds what the
// server holds
async function checkHistory(steps: Step[]): Promise<void> {
  const { user, workspaceId } = await signUp()
  const scope = Scope.workspace(workspaceId)
  const client = await SimClient.start(user)
  const model: Model = new Map()
  const elsewhere: Elsewhere = {
    user,
    workspaceId,
    gone: new Set(),
    expired: false,
  }

  for (const step of steps) {
    debug(`step ${JSON.stringify(step)}`)
    await run(client, elsewhere, model, step)
    // SYNC-G-202, SYNC-G-402, SYNC-G-404: whenever it is quiet and
    // shows the user signed in, the app shows every edit the user made, whether or not
    // its request has been answered or confirmed
    if (client.app.auth.isAuthenticated) {
      expect(withoutGone(shown(client, workspaceId), elsewhere)).toEqual(
        withoutGone(model, elsewhere)
      )
      await checkDiagnostics(client, model)
    }
  }
  // SYNC-G-108: changes made before the app found the session ended are
  // sent once the user signs in again
  if (elsewhere.expired) {
    debug('phase: sign in again')
    await signInAgain(client, elsewhere)
  }
  // A crash still armed strikes while the app catches up
  if (client.armed) {
    debug('phase: settle armed crash')
    await client.transport.deliverAll()
    await settle(client, workspaceId, null)
  }

  // SYNC-G-304, SYNC-G-315: from the same server state and the same
  // pending edits, catching up from what the live messages left and
  // loading everything show the same thing. Writes are blocked so the
  // server state holds.
  debug('phase: catch up')
  await client.crash({ blockWrites: true })
  const caughtUp = byKey(client.localState())
  debug('phase: load everything')
  await client.crash({ blockWrites: true, forget: [POOL_CACHE] })
  expect(byKey(client.localState())).toEqual(caughtUp)

  // SYNC-G-101, SYNC-G-301: once the network heals, every accepted edit is
  // on the server, and the client holds what the server holds
  debug('phase: heal')
  await client.crash()
  await client.transport.deliverAll()
  expect(client.app.commandQueue.pendingCount).toBe(0)
  // SYNC-G-114: every edit was valid, whatever its size or encoding. Only
  // a rename of a list deleted elsewhere may be refused; a delete of one
  // did what it wanted
  expect(
    client.app.commandQueue.rejections.filter(
      (rejection) =>
        !(
          rejection.method === 'PUT' &&
          [...elsewhere.gone].some((id) => rejection.path.endsWith(id))
        )
    )
  ).toEqual([])
  // SYNC-G-303: a list deleted elsewhere is gone here too, whatever this
  // device had queued for it
  expect(
    [...shown(client, workspaceId).keys()].filter((id) =>
      elsewhere.gone.has(id)
    )
  ).toEqual([])
  const server = await scopeState(elsewhere.user, scope)
  const serverLists = new Map(
    server
      .filter((object) => object.objectType === 'taskList')
      .map((list) => [list.id, (list as PoolTaskList).name])
  )
  expect(serverLists).toEqual(withoutGone(model, elsewhere))
  expect(byKey(client.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
  // SYNC-G-319: nothing in the history made the client's copy
  // really differ from the server's, so no check found it did
  expect(
    client.reports().filter((report) => report.kind === 'divergence')
  ).toEqual([])
  // SYNC-G-111: no start of the app sent a mutation again after its success
  // reached it, unless a crash left the command queued
  expect(client.ledger.resent).toEqual([])

  // SYNC-G-407: after any history, a change the server applied waits for a
  // sync message that includes it, whatever its answer said, and is
  // confirmed once one arrives
  debug('phase: confirm')
  client.run(() => void client.app.taskLists.createTaskList('Confirmed'))
  const answer = await answerTo(client, 'POST /api/task-lists')
  answer.deliver()
  await client.transport.quiet()
  expect(client.app.commandQueue.awaitingCount).toBe(1)
  // Under load the push can come after the network went quiet; all of this
  // stays well within the wait after which the app would pull for the
  // confirmation itself
  await until(async () => {
    await client.transport.deliverAll()
    return client.app.commandQueue.awaitingCount === 0
  })
  expect(client.app.commandQueue.awaitingCount).toBe(0)
}

const PROPERTY_OPTIONS = {
  numRuns: RUNS,
  plugins: [fc.timeout(RUN_TIMEOUT_MS)],
  seed: process.env.SIM_SEED ? Number(process.env.SIM_SEED) : undefined,
  path: process.env.SIM_PATH,
  endOnFailure: process.env.SIM_SHRINK === '0',
}

// SYNC-G-320: a create, so its temp copy waits to be flushed and its
// confirmation is on its way, when the user leaves and the app dies after
// the flush. Whether the confirmation lands during the flush depends on
// timing: about one history in 45 reaches the window
const leaveAfterCreateArb: fc.Arbitrary<Step[]> = fc
  .tuple(nameArb, fc.array(eventArb, { maxLength: 3 }))
  .map(([name, events]) => [
    { kind: 'create' as const, name },
    ...events,
    { kind: 'leaveAndCrash' as const },
  ])

describe('generated histories against the real server', () => {
  it(
    '[SYNC-G-101 property] [SYNC-G-111 property] [SYNC-G-801 property] [SYNC-G-804 property] [SYNC-G-805 property] [SYNC-G-806 property] [SYNC-G-114 property] [SYNC-G-202 property] [SYNC-G-203 property] [SYNC-G-301 property] [SYNC-G-303 property] [SYNC-G-304 property] [SYNC-G-305 property] [SYNC-G-315 property] [SYNC-G-316 property] [SYNC-G-319 property] [SYNC-G-402 property] [SYNC-G-404 property] [SYNC-G-407 property] [SYNC-G-408 property] keeps every accepted edit and shows it throughout, whatever its size, wherever the app crashes, however its requests overlap and whenever the user or an operator reloads from the server, and loads the same state however it syncs',
    async () => {
      await fc.assert(
        fc.property(fc.array(stepArb, { maxLength: 25 }), checkHistory),
        PROPERTY_OPTIONS
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )

  it(
    '[SYNC-G-320 property] keeps a cache it can catch up from when the app dies after a flush that overlapped sync messages',
    async () => {
      await fc.assert(
        fc.property(leaveAfterCreateArb, checkHistory),
        PROPERTY_OPTIONS
      )
    },
    RUNS * RUN_TIMEOUT_MS * 2
  )
})
