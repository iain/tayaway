// Generated histories of the command queue against a fake server that keeps
// mutation numbers as the real one does: a number at or below the last one
// it processed for a client is a duplicate, applied never again. The
// history decides when each request is answered and how: applied, applied
// with the answer lost, lost on the way, overloaded or rejected. Sessions
// end, the same or another user signs in, and the app restarts with
// requests still out. The queue's real storage runs on fake IndexedDB.
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fc from 'fast-check'
import { createPinia, setActivePinia } from 'pinia'
import { setTabCoordinatorForTests } from '@/api/tabCoordinator'
import { untilQuietOnFakeClock, useFakeClock } from '@/test/untilQuiet'
import type { MutationOptions } from '@/api/client'

type Answer = (outcome: { data: unknown; status: number } | Error) => void

type Send = (
  method: string,
  body: unknown,
  options: unknown
) => Promise<unknown>

// Each history's World answers what the app sends
const network = vi.hoisted(() => ({
  send: (() => new Promise<never>(() => {})) as Send,
}))

vi.mock('@/api/client', () => ({
  rawApi: {
    post: (_path: string, body: unknown, options: unknown) =>
      network.send('POST', body, options),
    put: (_path: string, body: unknown, options: unknown) =>
      network.send('PUT', body, options),
    patch: (_path: string, body: unknown, options: unknown) =>
      network.send('PATCH', body, options),
    delete: (_path: string, options: unknown) =>
      network.send('DELETE', undefined, options),
  },
}))
vi.mock('@/api/processPoolResponse', () => ({ processPoolResponse: vi.fn() }))
vi.mock('@/api/syncReporter', () => ({ reportSyncEvent: vi.fn() }))
vi.mock('@/router', () => ({ default: { push: vi.fn() } }))
vi.mock('./workspace', () => ({
  useWorkspaceStore: () => ({ currentWorkspaceId: null }),
}))

const app = vi.hoisted(() => ({
  toasts: [] as string[],
  socket: 'authenticated',
}))
vi.mock('./notifications', () => ({
  useNotificationsStore: () => ({
    showError: (message: string) => app.toasts.push(message),
  }),
}))
vi.mock('./websocket', () => ({
  useWebSocketStore: () => ({
    get state() {
      return app.socket
    },
    setClientId: () => {},
    follows: () => false,
    pullScope: () => {},
  }),
}))
// The app leaves for the sign-in page, and its socket closes
vi.mock('@/api/sessionExpired', () => ({
  handleSessionExpired: async () => {
    app.socket = 'disconnected'
    return true
  },
}))
// What a switch of users tears down that this test watches: the queue
vi.mock('@/api/teardownSession', () => ({
  teardownSession: async () => {
    const { useCommandQueueStore } = await import('./commandQueue')
    await useCommandQueueStore().reset()
  },
}))

import { useCommandQueueStore } from './commandQueue'
import { leavePreviousAccount } from '@/api/accountSwitch'
import { clearAll, getPendingCommands, getRejections } from '@/api/commandDb'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
// The queue loads these when it first needs them, which a history doesn't
// wait for
import './notifications'
import '@/api/sessionExpired'

const RUNS = Number(process.env.QUEUE_RUNS ?? 300)
// Replays a failure: QUEUE_SEED and QUEUE_PATH from its report
const replay = process.env.QUEUE_SEED
  ? { seed: Number(process.env.QUEUE_SEED), path: process.env.QUEUE_PATH }
  : {}
const QUEUE_OWNER_KEY = 'tayaway_last_user_id'
const USERS = ['alice', 'bob']

type Fate = 'ok' | 'lost' | 'network' | 'busy' | 'limited' | 'reject'

type Step =
  | { kind: 'edit'; item?: number; contested?: boolean }
  // Creates a new item, which later edits may change
  | { kind: 'create'; contested: boolean }
  // Many edits at once, as a long time offline leaves
  | { kind: 'burst'; size: number; item: number }
  // Another user changes an item: the server refuses this user's next
  // change to it, naming them as the cause
  | { kind: 'othersChange'; item: number }
  | { kind: 'answer'; pick: number; fate: Fate }
  | { kind: 'drain' }
  // Time passes, in which the queue may try again by itself
  | { kind: 'wait'; ms: number }
  | { kind: 'restart' }
  // The session ends elsewhere; the app finds out from its next answer
  | { kind: 'revoke' }
  | { kind: 'signInAgain' }
  | { kind: 'switchUser' }
  // The user can no longer reach the item: the server answers every change
  // to it with this status from now on
  | { kind: 'loseAccess'; item: number; status: number }

// Long enough for a retry to come due after one or a few. The 40 steps of the
// longest history stay below the two minutes after which a change that failed
// even once counts as stuck.
const waitArb: fc.Arbitrary<Step> = fc.record({
  kind: fc.constant('wait' as const),
  ms: fc.integer({ min: 1, max: 2_500 }),
})

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ kind: 'edit' as const }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      pick: fc.nat({ max: 5 }),
      fate: fc.constantFrom<Fate>(
        'ok',
        'ok',
        'lost',
        'network',
        'busy',
        'limited',
        'reject'
      ),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'drain' as const }) },
  { weight: 3, arbitrary: waitArb },
  { weight: 1, arbitrary: fc.constant({ kind: 'restart' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'revoke' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'signInAgain' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'switchUser' as const }) }
)

const TEMPORARY: Fate[] = ['lost', 'network', 'busy', 'limited']
const STUCK_AFTER = 5

// Histories where requests mostly fail for a while
const failingStepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ kind: 'edit' as const }) },
  {
    weight: 10,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      pick: fc.nat({ max: 3 }),
      fate: fc.constantFrom<Fate>(...TEMPORARY),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      pick: fc.nat({ max: 3 }),
      fate: fc.constant<Fate>('ok'),
    }),
  },
  { weight: 3, arbitrary: fc.constant({ kind: 'drain' as const }) },
  { weight: 3, arbitrary: waitArb },
  { weight: 1, arbitrary: fc.constant({ kind: 'restart' as const }) }
)

// Histories where edits go to a few items, and the user loses access to
// some of them, with changes to them queued, sent or answered
const accessStepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('edit' as const),
      item: fc.nat({ max: 2 }),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      pick: fc.nat({ max: 5 }),
      fate: fc.constantFrom<Fate>('ok', 'ok', 'lost', 'network', 'reject'),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('loseAccess' as const),
      item: fc.nat({ max: 2 }),
      status: fc.constantFrom(403, 404),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'drain' as const }) },
  { weight: 3, arbitrary: waitArb },
  { weight: 1, arbitrary: fc.constant({ kind: 'restart' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'revoke' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'signInAgain' as const }) }
)

// Items the server holds from the start; created ones are numbered from
// FIRST_CREATED, and exist on the server once their create is applied
const EXISTING_ITEMS = 3
const FIRST_CREATED = 100
const OTHER_USER = 'Carol'

// Histories of creates, edits that depend on them, contested changes,
// other users' changes and backlogs of any size
const dependentStepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('edit' as const),
      item: fc.nat({ max: 5 }),
      contested: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('create' as const),
      contested: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('burst' as const),
      size: fc.integer({ min: 5, max: 60 }),
      item: fc.nat({ max: 5 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('othersChange' as const),
      item: fc.nat({ max: 5 }),
    }),
  },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      pick: fc.nat({ max: 5 }),
      fate: fc.constantFrom<Fate>('ok', 'ok', 'lost', 'network', 'reject'),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'drain' as const }) },
  { weight: 3, arbitrary: waitArb },
  { weight: 1, arbitrary: fc.constant({ kind: 'restart' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'revoke' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'signInAgain' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'switchUser' as const }) }
)

type Request = {
  edit: number
  // Which start of the app sent it
  start: number
  clientId: string
  mutationId: number
  answer: Answer
}

function failure(status: number, extra: object = {}): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status }, extra)
}

// The server, and everything the history knows that the app may not
class World {
  user = USERS[0]!
  revoked = false
  // The app was told its session ended, and shows the sign-in page
  signedOut = false
  started = false
  starts = 0
  queue = useCommandQueueStore()

  edits = 0
  issuer = new Map<number, string>()
  itemOf = new Map<number, number>()
  // Items the user lost access to, and what the server answers for them
  lostItems = new Map<number, number>()
  bodies = new Map<number, unknown>()
  contested = new Set<number>()
  // Created items, by the edit that creates them
  createdBy = new Map<number, number>()
  // Items the server holds
  created = new Set<number>()
  // Who else changed each item, and which refusals named them
  changedBy = new Map<number, string>()
  conflictOf = new Map<string, string>()
  attributed = new Set<number>()
  held: Request[] = []
  lastProcessed = new Map<string, number>()
  outcomes = new Map<string, 'applied' | 'rejected'>()
  applied: { edit: number; clientId: string }[] = []
  rejected = new Set<number>()
  discarded = new Set<number>()
  numbers = new Map<number, string>()
  // Edits whose outcome reached the running app
  told = new Set<number>()
  // SYNC-G-110: temporary failures in a row this start of the app saw, by edit
  temporaryFailures = new Map<number, number>()
  violations: string[] = []

  constructor() {
    network.send = (_method, body, options) => this.receive(body, options)
  }

  private receive(body: unknown, options: unknown): Promise<unknown> {
    const edit = (body as { edit: number }).edit
    const { clientId, mutationId, ackedMutationId } = (
      options as MutationOptions
    ).syncMutation!
    const numbers = `${clientId}:${mutationId}`
    if (this.signedOut) {
      this.violations.push(`G-108: edit ${edit} sent while signed out`)
    }
    if (this.told.has(edit)) {
      this.violations.push(`G-111: edit ${edit} sent again after its outcome`)
    }
    if (this.issuer.get(edit) !== this.user) {
      this.violations.push(
        `G-106: ${this.issuer.get(edit)}'s edit ${edit} sent as ${this.user}`
      )
    }
    const known = this.numbers.get(edit)
    if (known !== undefined && known !== numbers) {
      this.violations.push(
        `G-107: edit ${edit} resent as ${numbers}, first ${known}`
      )
    }
    for (const [other, otherNumbers] of this.numbers) {
      if (other !== edit && otherNumbers === numbers) {
        this.violations.push(
          `G-107: edits ${other} and ${edit} share ${numbers}`
        )
      }
    }
    this.numbers.set(edit, numbers)
    // SYNC-G-112: a request carries one change, however many are queued,
    // and one goes at a time
    if (JSON.stringify(body) !== JSON.stringify(this.bodies.get(edit))) {
      this.violations.push(
        `G-112: edit ${edit} sent as ${JSON.stringify(body)}`
      )
    }
    const inFlight = this.held.filter(
      (request) => request.start === this.starts
    ).length
    if (inFlight > 0) {
      this.violations.push(
        `G-112: edit ${edit} sent with ${inFlight} requests in flight`
      )
    }
    const settled = this.lastProcessed.get(clientId) ?? 0
    if (ackedMutationId !== undefined && ackedMutationId > settled) {
      this.violations.push(
        `G-115: ${clientId} acknowledged ${ackedMutationId}, which it has no outcome for`
      )
    }
    return new Promise((resolve, reject) => {
      this.held.push({
        edit,
        start: this.starts,
        clientId,
        mutationId,
        answer: (outcome) => {
          if (outcome instanceof Error) {
            reject(outcome)
          } else {
            resolve(outcome)
          }
        },
      })
    })
  }

  // Processes a request as the server does: once per mutation number
  private process(request: Request, reject: boolean): 'applied' | 'rejected' {
    const key = `${request.clientId}:${request.mutationId}`
    const last = this.lastProcessed.get(request.clientId) ?? 0
    if (request.mutationId <= last) {
      return this.outcomes.get(key) ?? 'applied'
    }
    this.lastProcessed.set(request.clientId, request.mutationId)
    const item = this.itemOf.get(request.edit)!
    // SYNC-G-602: a change to an item whose create the server hasn't
    // applied finds nothing to change, and is refused on its own
    const missing =
      this.createdBy.get(item) !== undefined &&
      this.createdBy.get(item) !== request.edit &&
      !this.created.has(item)
    // SYNC-G-604: the first change to an item since someone else changed
    // it is refused, as made without seeing theirs
    const conflictBy = this.changedBy.get(item)
    if (reject || missing || conflictBy !== undefined) {
      this.outcomes.set(key, 'rejected')
      this.rejected.add(request.edit)
      if (conflictBy !== undefined) {
        this.conflictOf.set(key, conflictBy)
        this.attributed.add(request.edit)
        this.changedBy.delete(item)
      }
      return 'rejected'
    }
    if (this.createdBy.get(item) === request.edit) {
      this.created.add(item)
    }
    if (this.applied.some((change) => change.edit === request.edit)) {
      this.violations.push(`G-102: edit ${request.edit} applied twice`)
    }
    this.applied.push({ edit: request.edit, clientId: request.clientId })
    this.outcomes.set(key, 'applied')
    return 'applied'
  }

  async answer(pick: number, fate: Fate): Promise<void> {
    const request = this.held.splice(pick % this.held.length, 1)[0]
    if (!request) return
    await this.checkStored(request)
    this.countFailure(request, fate)
    if (this.revoked) {
      this.reply(request, failure(401), 'signedOut')
    } else if (fate === 'network') {
      this.reply(request, new TypeError('Failed to fetch'))
    } else if (fate === 'busy') {
      this.reply(request, failure(503))
    } else if (fate === 'limited') {
      this.reply(request, failure(429, { retryAfterMs: 1 }))
    } else {
      const lostWith = this.lostItems.get(this.itemOf.get(request.edit)!)
      const outcome = this.process(
        request,
        fate === 'reject' || lostWith !== undefined
      )
      if (fate === 'lost') {
        this.reply(request, new TypeError('Failed to fetch'))
      } else if (outcome === 'rejected') {
        // A resend gets the stored outcome, its attribution included
        const conflictBy = this.conflictOf.get(
          `${request.clientId}:${request.mutationId}`
        )
        const extra: { conflictBy?: string } = {}
        if (conflictBy !== undefined) extra.conflictBy = conflictBy
        this.reply(request, failure(lostWith ?? 422, extra), 'outcome')
      } else {
        this.reply(request, { data: null, status: 200 }, 'outcome')
      }
    }
  }

  private countFailure(request: Request, fate: Fate): void {
    if (request.start === this.starts && !this.revoked) {
      if (TEMPORARY.includes(fate)) {
        const before = this.temporaryFailures.get(request.edit) ?? 0
        this.temporaryFailures.set(request.edit, before + 1)
      } else {
        this.temporaryFailures.delete(request.edit)
      }
    }
  }

  // SYNC-G-110: a change that keeps failing is shown as stuck after five
  // failures in a row, never before, and stays queued
  async checkStuck(): Promise<void> {
    const queued = await getPendingCommands()
    for (const [edit, failures] of this.temporaryFailures) {
      const command = queued.find(
        (each) => (each.body as { edit: number }).edit === edit
      )
      const shown = this.queue.pendingList.find(
        (summary) => summary.id === command?.id
      )
      if (!command) {
        this.violations.push(
          `G-110: edit ${edit} left the queue after ${failures} temporary failures`
        )
      } else if (failures >= STUCK_AFTER && shown?.stuck !== true) {
        this.violations.push(
          `G-110: edit ${edit} not shown stuck after ${failures} temporary failures`
        )
      } else if (failures < STUCK_AFTER && shown?.stuck === true) {
        this.violations.push(
          `G-110: edit ${edit} shown stuck after ${failures} temporary failures`
        )
      }
    }
  }

  // The server still processes what a dead start of the app sent, but its
  // page is gone, so the answer reaches nobody
  private reply(
    request: Request,
    answer: Parameters<Answer>[0],
    tells: 'outcome' | 'signedOut' | 'nothing' = 'nothing'
  ): void {
    if (request.start === this.starts) {
      if (tells === 'outcome') {
        this.told.add(request.edit)
      } else if (tells === 'signedOut') {
        this.signedOut = true
      }
      request.answer(answer)
    }
  }

  // SYNC-G-113: the stored command says who issued it, with which protocol,
  // under which numbers, whatever session sends it
  private async checkStored(request: Request): Promise<void> {
    const stored = (await getPendingCommands()).find(
      (command) => (command.body as { edit: number }).edit === request.edit
    )
    if (stored) {
      const expected = [
        this.issuer.get(request.edit),
        PROTOCOL_VERSION,
        request.clientId,
        request.mutationId,
      ]
      const actual = [
        stored.issuerUserId,
        stored.protocolVersion,
        stored.clientId,
        stored.mutationId,
      ]
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        this.violations.push(
          `G-113: edit ${request.edit} stored as ${JSON.stringify(actual)}`
        )
      }
    }
  }

  edit(
    item: number,
    options: { contested?: boolean; creates?: boolean } = {}
  ): void {
    this.edits += 1
    const edit = this.edits
    this.issuer.set(edit, this.user)
    this.itemOf.set(edit, item)
    let body: object = { edit }
    if (options.creates) {
      this.createdBy.set(item, edit)
      body = { edit, item, creates: true }
    } else if (item !== 0) {
      body = { edit, item }
    }
    this.bodies.set(edit, body)
    const queueOptions: { contested?: boolean } = {}
    if (options.contested) {
      this.contested.add(edit)
      queueOptions.contested = true
    }
    void this.queue
      .enqueue(
        'PUT',
        `/items/${edit}`,
        body,
        {
          kind: 'update',
          objectType: 'taskItem',
          objectId: `item-${item}`,
          pendingId: `pending-${edit}`,
        },
        queueOptions
      )
      .catch(() => undefined)
  }

  // An item the history names: one the server holds from the start, or
  // one this history created
  itemAt(pick: number): number {
    const items = [...Array(EXISTING_ITEMS).keys(), ...this.createdBy.keys()]
    return items[pick % items.length]!
  }

  // SYNC-G-508: a contested change is shown as not certain for as long
  // as it is queued, and no other change is. A restart while signed out
  // doesn't start the queue: the app shows the sign-in page, not changes.
  async checkContested(): Promise<void> {
    if (!this.started) return

    for (const command of await getPendingCommands()) {
      const edit = (command.body as { edit: number }).edit
      const shown = this.queue.pendingList.find(
        (summary) => summary.id === command.id
      )
      if (this.contested.has(edit) && shown?.contested !== true) {
        this.violations.push(
          `G-508: contested edit ${edit} queued but not shown as contested`
        )
      } else if (!this.contested.has(edit) && shown?.contested === true) {
        this.violations.push(`G-508: edit ${edit} shown as contested`)
      }
    }
  }

  async restart(): Promise<void> {
    this.starts += 1
    this.temporaryFailures.clear()
    this.queue.$reset()
    setActivePinia(createPinia())
    this.queue = useCommandQueueStore()
    this.started = false
    if (!this.signedOut) {
      await this.start()
    }
  }

  async start(): Promise<void> {
    app.socket = 'authenticated'
    this.started = true
    await this.queue.initialize()
  }

  async signIn(user: string): Promise<void> {
    const previous = this.user
    if (user !== previous) {
      const kept = (await getPendingCommands()).map(
        (command) => (command.body as { edit: number }).edit
      )
      const unseen = (await getRejections()).map(
        (rejection) => (rejection.body as { edit: number }).edit
      )
      const toasts = app.toasts.length
      await leavePreviousAccount(previous, user)
      if (kept.length > 0 && app.toasts.length === toasts) {
        this.violations.push(
          `G-103: ${kept.length} changes discarded unreported`
        )
      }
      if (unseen.length > 0 && app.toasts.length === toasts) {
        this.violations.push(
          `G-601: ${unseen.length} rejections discarded unreported`
        )
      }
      if (this.queue.rejections.length > 0) {
        this.violations.push(
          'G-106: the previous user’s rejections are still listed'
        )
      }
      for (const edit of kept) this.discarded.add(edit)
      for (const edit of unseen) this.discarded.add(edit)
    }
    this.user = user
    localStorage.setItem(QUEUE_OWNER_KEY, user)
    this.revoked = false
    this.signedOut = false
    if (this.started) {
      app.socket = 'authenticated'
      void this.queue.processQueue()
    } else {
      await this.start()
    }
  }

  async step(step: Step): Promise<void> {
    if (step.kind === 'edit' && !this.signedOut) {
      this.edit(this.itemAt(step.item ?? 0), { contested: step.contested })
    } else if (step.kind === 'create' && !this.signedOut) {
      const item = FIRST_CREATED + this.createdBy.size
      this.edit(item, { creates: true, contested: step.contested })
    } else if (step.kind === 'burst' && !this.signedOut) {
      for (let i = 0; i < step.size; i++) {
        this.edit(this.itemAt(step.item))
      }
    } else if (step.kind === 'othersChange') {
      this.changedBy.set(this.itemAt(step.item), OTHER_USER)
    } else if (step.kind === 'answer') {
      await this.answer(step.pick, step.fate)
    } else if (step.kind === 'drain' && !this.signedOut) {
      void this.queue.processQueue()
    } else if (step.kind === 'wait') {
      vi.advanceTimersByTime(step.ms)
    } else if (step.kind === 'restart') {
      await this.restart()
    } else if (step.kind === 'revoke') {
      this.revoked = true
    } else if (step.kind === 'signInAgain' && this.signedOut) {
      await this.signIn(this.user)
    } else if (step.kind === 'switchUser' && this.signedOut) {
      await this.signIn(USERS.find((user) => user !== this.user)!)
    } else if (step.kind === 'loseAccess') {
      this.lostItems.set(step.item, step.status)
    }
    await untilQuietOnFakeClock()
  }

  // The network heals and the user is signed in: everything goes
  async heal(): Promise<void> {
    if (this.revoked || this.signedOut) {
      this.revoked = true
      this.signedOut = true
      await this.signIn(this.user)
    }
    for (let round = 0; round < 200; round++) {
      while (this.held.length > 0) {
        await this.answer(0, 'ok')
        await untilQuietOnFakeClock()
      }
      const left = await getPendingCommands()
      if (left.length === 0 && !this.queue.isProcessing) return
      void this.queue.processQueue()
      await untilQuietOnFakeClock()
    }
  }
}

describe('the command queue over generated histories', () => {
  beforeEach(async () => {
    useFakeClock()
    // The queue spreads its retries at random, which a replay must repeat
    vi.spyOn(Math, 'random').mockReturnValue(0.1)
    setTabCoordinatorForTests({
      isSender: () => true,
      post: () => {},
      onMessage: () => {},
      onBecomeSender: () => {},
    })
    setActivePinia(createPinia())
  })

  afterEach(() => {
    setTabCoordinatorForTests(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('[SYNC-G-601 property] [SYNC-S-029 property] [SYNC-G-102 property] [SYNC-G-103 property] [SYNC-G-104 property] [SYNC-G-106 property] [SYNC-G-107 property] [SYNC-G-108 property] [SYNC-G-111 property] [SYNC-G-113 property] [SYNC-G-115 property] [SYNC-G-401 property] [SYNC-G-603 property] applies every change once and in order, or reports it, however its requests are answered and whoever signs in', async () => {
    await fc.assert(
      fc.property(fc.array(stepArb, { maxLength: 30 }), async (steps) => {
        await clearAll()
        localStorage.clear()
        localStorage.setItem(QUEUE_OWNER_KEY, USERS[0]!)
        app.toasts = []
        setActivePinia(createPinia())
        const world = new World()
        await world.start()
        try {
          for (const step of steps) {
            await world.step(step)
          }
          await world.heal()

          expect(world.violations).toEqual([])
          // SYNC-G-104, SYNC-G-603: the queue empties, a rejection
          // holding nothing up
          expect(await getPendingCommands()).toEqual([])
          expect(world.queue.pendingCount).toBe(0)
          // SYNC-G-104, SYNC-G-108: only the server's verdicts are
          // rejections, never a lost answer, overload or expiry
          const reported = world.queue.rejections.map(
            (rejection) => (rejection.body as { edit: number }).edit
          )
          expect(reported.filter((edit) => !world.rejected.has(edit))).toEqual(
            []
          )
          // SYNC-G-103: each change was applied, or the user was told
          for (let edit = 1; edit <= world.edits; edit++) {
            const applied = world.applied.some((change) => change.edit === edit)
            const told = reported.includes(edit) || world.discarded.has(edit)
            expect({ edit, accountedFor: applied || told }).toEqual({
              edit,
              accountedFor: true,
            })
          }
          // SYNC-G-401: one client's changes apply in the order issued
          for (const clientId of new Set(
            world.applied.map((change) => change.clientId)
          )) {
            const order = world.applied
              .filter((change) => change.clientId === clientId)
              .map((change) => change.edit)
            expect(order).toEqual([...order].sort((a, b) => a - b))
          }
        } finally {
          world.queue.$reset()
        }
      }),
      {
        numRuns: RUNS,
        ...replay,
        examples: [
          // A rejection nobody dismissed, then the session ends and
          // another user signs in (SYNC-S-029)
          [
            [
              { kind: 'edit' },
              { kind: 'edit' },
              { kind: 'answer', pick: 0, fate: 'reject' },
              { kind: 'revoke' },
              { kind: 'answer', pick: 0, fate: 'ok' },
              { kind: 'switchUser' },
              { kind: 'restart' },
            ],
          ],
        ],
      }
    )
  }, 120_000)

  it('[SYNC-G-110 property] shows a change that keeps failing as stuck, after five temporary failures in a row and never before, and keeps it queued', async () => {
    await fc.assert(
      fc.property(
        fc.array(failingStepArb, { minLength: 10, maxLength: 40 }),
        async (steps) => {
          await clearAll()
          localStorage.clear()
          localStorage.setItem(QUEUE_OWNER_KEY, USERS[0]!)
          app.toasts = []
          setActivePinia(createPinia())
          const world = new World()
          await world.start()
          try {
            for (const step of steps) {
              await world.step(step)
              await world.checkStuck()
            }
            expect(world.violations).toEqual([])
          } finally {
            world.queue.$reset()
          }
        }
      ),
      { numRuns: RUNS, ...replay }
    )
  }, 240_000)

  it('[SYNC-G-703 property] settles and reports every queued change to something the user lost access to, sends it no more, and holds nothing else up', async () => {
    await fc.assert(
      fc.property(fc.array(accessStepArb, { maxLength: 30 }), async (steps) => {
        await clearAll()
        localStorage.clear()
        localStorage.setItem(QUEUE_OWNER_KEY, USERS[0]!)
        app.toasts = []
        setActivePinia(createPinia())
        const world = new World()
        await world.start()
        try {
          for (const step of steps) {
            await world.step(step)
          }
          await world.heal()

          // G-111 among them: nothing is sent again once answered
          expect(world.violations).toEqual([])
          expect(await getPendingCommands()).toEqual([])
          expect(world.queue.pendingCount).toBe(0)
          const reported = world.queue.rejections.map(
            (rejection) => (rejection.body as { edit: number }).edit
          )
          expect(reported.filter((edit) => !world.rejected.has(edit))).toEqual(
            []
          )
          for (let edit = 1; edit <= world.edits; edit++) {
            const applied = world.applied.some((change) => change.edit === edit)
            const told = reported.includes(edit) || world.discarded.has(edit)
            expect({ edit, accountedFor: applied || told }).toEqual({
              edit,
              accountedFor: true,
            })
          }
          // Reported once, in the list the sync panel shows (SYNC-G-601)
          expect(new Set(reported).size).toBe(reported.length)
        } finally {
          world.queue.$reset()
        }
      }),
      { numRuns: RUNS, ...replay }
    )
  }, 120_000)

  it('[SYNC-G-112 property] [SYNC-G-508 property] [SYNC-G-602 property] [SYNC-G-604 property] sends a backlog of any size one change at a time, shows a contested change as uncertain while queued, refuses changes built on a refused create on their own, and names whoever else caused a refusal', async () => {
    await fc.assert(
      fc.property(
        fc.array(dependentStepArb, { maxLength: 30 }),
        async (steps) => {
          await clearAll()
          localStorage.clear()
          localStorage.setItem(QUEUE_OWNER_KEY, USERS[0]!)
          app.toasts = []
          setActivePinia(createPinia())
          const world = new World()
          await world.start()
          try {
            for (const step of steps) {
              await world.step(step)
              await world.checkContested()
            }
            await world.heal()

            expect(world.violations).toEqual([])
            expect(await getPendingCommands()).toEqual([])
            const reported = world.queue.rejections.map(
              (rejection) => (rejection.body as { edit: number }).edit
            )
            for (let edit = 1; edit <= world.edits; edit++) {
              const applied = world.applied.some(
                (change) => change.edit === edit
              )
              const told = reported.includes(edit) || world.discarded.has(edit)
              expect({ edit, accountedFor: applied || told }).toEqual({
                edit,
                accountedFor: true,
              })
            }
            // SYNC-G-602: skip and continue. A change to an item whose
            // create was refused is still sent as itself, refused, and
            // reported; it is never applied
            for (const [item, create] of world.createdBy) {
              if (world.rejected.has(create)) {
                for (const [edit, itemOfEdit] of world.itemOf) {
                  if (itemOfEdit === item && edit > create) {
                    const settled =
                      world.rejected.has(edit) || world.discarded.has(edit)
                    expect({ edit, refusedOrDiscarded: settled }).toEqual({
                      edit,
                      refusedOrDiscarded: true,
                    })
                  }
                }
              }
            }
            // SYNC-G-604: a refusal another user's change caused names
            // them, through lost answers and restarts; no other does
            for (const rejection of world.queue.rejections) {
              const edit = (rejection.body as { edit: number }).edit
              const named = rejection.reason.includes(
                `${OTHER_USER} changed it first`
              )
              expect({ edit, named }).toEqual({
                edit,
                named: world.attributed.has(edit),
              })
            }
          } finally {
            world.queue.$reset()
          }
        }
      ),
      { numRuns: RUNS, ...replay }
    )
  }, 240_000)
})
