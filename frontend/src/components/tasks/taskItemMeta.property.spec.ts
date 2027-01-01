// Generated histories of a user adding and ticking off task items through
// the real stores and command queue, against a fake server whose clock is
// years away from the phone's. Answers come applied, lost after applying,
// or not at all; sync messages come before or after the answer, or late
// with older state; another member ticks items too; the app restarts with
// requests out. Whenever the app could look, a time it shows as final is
// one the server assigned (SYNC-G-406).
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fc from 'fast-check'
import { createPinia, setActivePinia } from 'pinia'
import { setTabCoordinatorForTests } from '@/api/tabCoordinator'
import { untilQuietOnFakeClock } from '@/test/untilQuiet'
import type { MutationOptions } from '@/api/client'
import type { PoolTaskItem } from '@/types/pool'

type Send = (
  method: string,
  path: string,
  body: unknown,
  options: unknown
) => Promise<unknown>

const network = vi.hoisted(() => ({
  send: (() => new Promise<never>(() => {})) as Send,
}))

vi.mock('@/api/client', () => ({
  rawApi: {
    post: (path: string, body: unknown, options: unknown) =>
      network.send('POST', path, body, options),
    put: (path: string, body: unknown, options: unknown) =>
      network.send('PUT', path, body, options),
    patch: (path: string, body: unknown, options: unknown) =>
      network.send('PATCH', path, body, options),
    delete: (path: string, options: unknown) =>
      network.send('DELETE', path, undefined, options),
  },
}))
vi.mock('@/api/syncReporter', () => ({ reportSyncEvent: vi.fn() }))
vi.mock('@/router', () => ({ default: { push: vi.fn() } }))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: () => ({ currentWorkspaceId: 'ws-1' }),
}))
vi.mock('@/stores/notifications', () => ({
  useNotificationsStore: () => ({ showError: () => {}, showInfo: () => {} }),
}))
const socket = vi.hoisted(() => ({
  changedBy: {} as Record<string, { userId: string; at: number }>,
}))
vi.mock('@/stores/websocket', () => ({
  useWebSocketStore: () => ({
    state: 'authenticated',
    userId: 'alice',
    get changedBy() {
      return socket.changedBy
    },
    setClientId: () => {},
    follows: () => true,
    pullScope: () => {},
  }),
}))

import { Scope } from '@/api/scope'
import { emitSyncApplied } from '@/api/syncEvents'
import { clearAll } from '@/api/commandDb'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useTaskItemsStore } from '@/stores/taskItems'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { taskItemMeta } from './taskItemMeta'

const RUNS = Number(process.env.META_RUNS ?? 300)
const SCOPE = Scope.workspace('ws-1')
const LIST = 'list-1'

type Fate = 'ok' | 'pullFirst' | 'lost' | 'network'

type Step =
  | { kind: 'add' }
  | { kind: 'toggle'; pick: number }
  | { kind: 'othersToggle'; pick: number }
  | { kind: 'answer'; pick: number; fate: Fate }
  | { kind: 'pull' }
  | { kind: 'latePull'; back: number }
  | { kind: 'drain' }
  | { kind: 'restart' }

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: fc.constant({ kind: 'add' as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('toggle' as const),
      pick: fc.nat({ max: 4 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('othersToggle' as const),
      pick: fc.nat({ max: 4 }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('answer' as const),
      pick: fc.nat({ max: 3 }),
      fate: fc.constantFrom<Fate>('ok', 'pullFirst', 'lost', 'network'),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'pull' as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('latePull' as const),
      back: fc.nat({ max: 3 }),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'drain' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'restart' as const }) }
)

type Held = {
  start: number
  method: string
  path: string
  body: Record<string, unknown>
  clientId: string
  mutationId: number
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

type Message = {
  objects: PoolTaskItem[]
  confirmedMutations: number[]
  changedBy: Record<string, string>
}

// The server's clock runs years ahead of the phone's, so a phone's guess
// can never pass for a time the server assigned
function serverTime(tick: number): string {
  return new Date(Date.UTC(2031, 0, 1) + tick * 1000).toISOString()
}

class World {
  tick = 0
  starts = 0
  items = new Map<string, PoolTaskItem>()
  // Every time the server gave each item, as added and completed
  assigned = new Map<string, Set<string>>()
  authors = new Map<string, string>()
  othersChanged = new Set<string>()
  processed = new Map<string, number>()
  outcomes = new Map<string, PoolTaskItem>()
  confirmable: number[] = []
  messages: Message[] = []
  held: Held[] = []
  violations: string[] = []

  constructor() {
    network.send = (method, path, body, options) =>
      this.receive(method, path, body, options)
    this.serverAdd('item-0', 'bob')
    this.othersChanged.add('item-0')
  }

  private now(): string {
    this.tick += 1
    return serverTime(this.tick)
  }

  private remember(id: string, time: string): void {
    const times = this.assigned.get(id) ?? new Set<string>()
    times.add(time)
    this.assigned.set(id, times)
  }

  private serverAdd(id: string, author: string): PoolTaskItem {
    const now = this.now()
    const item: PoolTaskItem = {
      id,
      objectType: 'taskItem',
      taskListId: LIST,
      userId: author,
      content: id,
      completedAt: null,
      position: this.items.size + 1,
      due: null,
      showWithoutTime: false,
      assigneeUserId: null,
      completedByUserId: null,
      recurrenceRules: null,
      repeatFrom: null,
      description: null,
      createdAt: now,
      updatedAt: now,
    }
    this.items.set(id, item)
    this.authors.set(id, author)
    this.remember(id, now)
    return item
  }

  private serverToggle(
    id: string,
    completed: boolean,
    author: string
  ): PoolTaskItem {
    const now = this.now()
    let completedAt: string | null = null
    if (completed) {
      completedAt = now
      this.remember(id, now)
    }
    const item = { ...this.items.get(id)!, completedAt, updatedAt: now }
    this.items.set(id, item)
    this.authors.set(id, author)
    return item
  }

  private receive(
    method: string,
    path: string,
    body: unknown,
    options: unknown
  ): Promise<unknown> {
    const { clientId, mutationId } = (options as MutationOptions).syncMutation!
    return new Promise((resolve, reject) => {
      this.held.push({
        start: this.starts,
        method,
        path,
        body: body as Record<string, unknown>,
        clientId,
        mutationId,
        resolve,
        reject,
      })
    })
  }

  // Once per mutation number, as the real server does
  private process(request: Held): PoolTaskItem {
    const key = `${request.clientId}:${request.mutationId}`
    const last = this.processed.get(request.clientId) ?? 0
    if (request.mutationId > last) {
      this.processed.set(request.clientId, request.mutationId)
      let item: PoolTaskItem
      if (request.method === 'POST') {
        item = this.serverAdd(String(request.body.id), 'alice')
      } else {
        const id = request.path.split('/').pop()!
        item = this.serverToggle(id, request.body.completed === true, 'alice')
      }
      this.outcomes.set(key, item)
      this.confirmable.push(request.mutationId)
      this.record()
    }
    return this.outcomes.get(key)!
  }

  // The sync message the server would send now
  private record(): void {
    this.messages.push({
      objects: [...this.items.values()],
      confirmedMutations: [...this.confirmable],
      changedBy: Object.fromEntries(this.authors),
    })
  }

  deliver(message: Message | undefined): void {
    if (!message) return
    useObjectPoolStore().importObjects(message.objects, { scope: SCOPE })
    const at = Date.now()
    for (const [id, userId] of Object.entries(message.changedBy)) {
      socket.changedBy = { ...socket.changedBy, [id]: { userId, at } }
    }
    emitSyncApplied({
      scope: SCOPE,
      confirmedMutations: message.confirmedMutations,
      reset: false,
    })
  }

  async answer(pick: number, fate: Fate): Promise<void> {
    const request = this.held.splice(pick % this.held.length, 1)[0]
    if (!request) return
    const live = request.start === this.starts
    if (fate === 'network') {
      if (live) request.reject(new TypeError('Failed to fetch'))
      return
    }
    const item = this.process(request)
    if (fate === 'pullFirst') {
      this.deliver(this.messages.at(-1))
    }
    if (!live) return
    if (fate === 'lost') {
      request.reject(new TypeError('Failed to fetch'))
    } else {
      request.resolve({
        data: { objects: [item] },
        status: 200,
        syncScopes: [SCOPE],
      })
    }
  }

  // The pool's own items, by index
  itemAt(pick: number): PoolTaskItem | undefined {
    const items = useObjectPoolStore().getAll('taskItem')
    return items[pick % Math.max(items.length, 1)]
  }

  async restart(): Promise<void> {
    this.starts += 1
    const cached = [...useObjectPoolStore().serverObjectsIn(SCOPE)]
    useCommandQueueStore().$reset()
    setActivePinia(createPinia())
    socket.changedBy = {}
    useObjectPoolStore().importObjects(cached, {
      scope: SCOPE,
      fromCache: true,
    })
    await useCommandQueueStore().initialize()
  }

  async step(step: Step): Promise<void> {
    if (step.kind === 'add') {
      void useTaskItemsStore()
        .addItem(LIST, 'Tent')
        .catch(() => undefined)
    } else if (step.kind === 'toggle') {
      const item = this.itemAt(step.pick)
      if (item) {
        void useTaskItemsStore()
          .updateItem(LIST, item.id, { completed: item.completedAt === null })
          .catch(() => undefined)
      }
    } else if (step.kind === 'othersToggle') {
      const id = [...this.items.keys()][step.pick % this.items.size]!
      this.serverToggle(id, this.items.get(id)!.completedAt === null, 'bob')
      this.othersChanged.add(id)
      this.record()
    } else if (step.kind === 'answer') {
      await this.answer(step.pick, step.fate)
    } else if (step.kind === 'pull') {
      this.deliver(this.messages.at(-1))
    } else if (step.kind === 'latePull') {
      this.deliver(this.messages.at(-2 - step.back))
    } else if (step.kind === 'drain') {
      void useCommandQueueStore().processQueue()
    } else {
      await this.restart()
    }
    await untilQuietOnFakeClock()
    this.look()
  }

  // What the app shows for each item, whenever the user could look
  look(): void {
    const pool = useObjectPoolStore()
    const status = useSyncStatusStore()
    for (const item of pool.getAll('taskItem')) {
      const lines = taskItemMeta(item, pool, 'en')
      const assigned = this.assigned.get(item.id) ?? new Set<string>()
      const added = lines[0]!
      if (!added.endsWith('just now, not saved yet')) {
        if (!assigned.has(item.createdAt)) {
          this.violations.push(
            `${item.id}: "${added}" shown as final from ${item.createdAt}`
          )
        }
      }
      const completed = lines[1]
      if (completed && completed !== 'Completed just now, not saved yet') {
        if (!assigned.has(item.completedAt!)) {
          this.violations.push(
            `${item.id}: "${completed}" shown as final from ${item.completedAt}`
          )
        }
      }
      const byOthers = status.objectState('taskItem', item.id).changedByOthers
      if (byOthers && !this.othersChanged.has(item.id)) {
        this.violations.push(
          `${item.id}: its own confirmed change shown as someone else's`
        )
      }
    }
  }

  async heal(): Promise<void> {
    for (let round = 0; round < 50; round++) {
      while (this.held.length > 0) {
        await this.answer(0, 'ok')
        await untilQuietOnFakeClock()
      }
      this.deliver(this.messages.at(-1))
      await untilQuietOnFakeClock()
      this.look()
      if (useCommandQueueStore().pendingCount === 0) return
      void useCommandQueueStore().processQueue()
      await untilQuietOnFakeClock()
    }
  }
}

describe('task item times over generated histories', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    setTabCoordinatorForTests({
      isSender: () => true,
      post: () => {},
      onMessage: () => {},
      onBecomeSender: () => {},
    })
    localStorage.clear()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    setTabCoordinatorForTests(null)
    vi.useRealTimers()
  })

  it('[SYNC-G-406 property] shows a time as final only once the server assigned it, and never its own confirmed change as someone else’s, however answers and sync messages come', async () => {
    await fc.assert(
      fc.property(fc.array(stepArb, { maxLength: 25 }), async (steps) => {
        await clearAll()
        localStorage.clear()
        setActivePinia(createPinia())
        socket.changedBy = {}
        const world = new World()
        world.deliver({
          objects: [...world.items.values()],
          confirmedMutations: [],
          changedBy: {},
        })
        await useCommandQueueStore().initialize()
        try {
          for (const step of steps) {
            await world.step(step)
          }
          await world.heal()

          expect(world.violations).toEqual([])
          // Once everything is confirmed, every time is the server's
          const pool = useObjectPoolStore()
          for (const item of pool.getAll('taskItem')) {
            expect(taskItemMeta(item, pool, 'en').join('\n')).not.toContain(
              'not saved yet'
            )
          }
        } finally {
          useCommandQueueStore().$reset()
        }
      }),
      { numRuns: RUNS }
    )
  }, 240_000)
})
