import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fc from 'fast-check'
import { createPinia, setActivePinia } from 'pinia'
import { setTabCoordinatorForTests } from '@/api/tabCoordinator'
import {
  addCommand,
  addRejection,
  assignMutationId,
  clearAll,
} from '@/api/commandDb'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { Scope } from '@/api/scope'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useSyncStatusStore, type SyncDiagnostics } from '@/stores/syncStatus'
import { useWebSocketStore } from '@/stores/websocket'
import { makeEvent } from './factories'
import { loadDiagnostics } from './loadDiagnostics'

vi.mock('@/api/client', () => ({
  rawApi: { post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  api: { get: vi.fn() },
}))
vi.mock('@/api/syncReporter', () => ({
  reportSyncEvent: vi.fn(),
  flushSyncReports: vi.fn(),
}))
vi.mock('@/router', () => ({ default: { push: vi.fn() } }))

// Snapshots taken at different times
function withoutTime(snapshot: SyncDiagnostics): SyncDiagnostics {
  return { ...snapshot, generatedAt: '' }
}

async function freshStores(): Promise<void> {
  await clearAll()
  setActivePinia(createPinia())
}

describe('[SYNC-G-806] loading a diagnostic snapshot into a test harness', () => {
  beforeEach(async () => {
    // Another tab sends, so a loaded queue stays as reported: a drain
    // would change it under the assertion, and one left running would
    // number its commands into the next run's fresh stores
    setTabCoordinatorForTests({
      isSender: () => false,
      post: () => {},
      onMessage: () => {},
      onBecomeSender: () => {},
    })
    await freshStores()
  })

  it('[SYNC-G-806] reproduces the state a live client reported', async () => {
    const queued = await addCommand({
      method: 'PUT',
      path: '/api/events/evt-1',
      body: { name: 'typed by the user' },
      protocolVersion: PROTOCOL_VERSION,
    })
    await assignMutationId(queued)
    await addCommand({
      method: 'DELETE',
      path: '/api/expenses/exp-1',
      protocolVersion: PROTOCOL_VERSION,
    })
    await addRejection({
      id: 'rejected-1',
      label: 'expense',
      reason: 'Too large',
      method: 'POST',
      path: '/api/expenses',
      body: { description: 'typed by the user' },
      rejectedAt: 5,
    })
    const socket = useWebSocketStore()
    socket.restoreScope({ scope: Scope.workspace('ws-1'), cursor: 'cursor-1' })
    socket.syncProblems = [
      {
        scope: Scope.workspace('ws-1'),
        objectType: 'hologram',
        id: 'h-1',
        error: 'unknown object type',
      },
    ]
    socket.connectionHistory = [
      { at: 1, event: 'connecting', cause: 'connect' },
      { at: 2, event: 'disconnected', cause: 'closed 1006' },
    ]
    socket.overwrites = 2
    const pool = useObjectPoolStore()
    pool.importObjects([makeEvent({ name: 'Server' })], {
      scope: Scope.workspace('ws-1'),
    })
    pool.confirmPending(pool.addPending('event', 'evt-1', { name: 'Shown' }))
    await useCommandQueueStore().initialize()
    const reported = useSyncStatusStore().diagnostics()

    await freshStores()
    await loadDiagnostics(reported)

    expect(reported).toMatchObject({
      connection: 'offline',
      possiblyStale: true,
      counts: { corrections: 1, overwrites: 2, rejections: 1 },
    })
    const loaded = useSyncStatusStore().diagnostics()
    expect(withoutTime(loaded)).toEqual(withoutTime(reported))
    expect(loaded.pending.map((c) => c.mutationId)).toEqual([1, undefined])
    expect(JSON.stringify(loaded)).not.toContain('typed by the user')
  })

  // Any state a client can report while offline, as a reload leaves it:
  // no attempts counted and nothing awaiting confirmation yet
  const idArb = fc.uuid()
  const snapshotArb = fc
    .record({
      gitSha: fc.option(fc.constantFrom('abc1234', 'def5678'), { nil: null }),
      lastContactAt: fc.option(fc.nat(), { nil: null }),
      roundTripMs: fc.option(fc.nat({ max: 10_000 }), { nil: null }),
      hasSynced: fc.boolean(),
      storageAtRisk: fc.boolean(),
      // As crypto.randomUUID makes them
      clientId: fc.uuid({ version: 4 }),
      cursors: fc.dictionary(
        idArb.map((id) => `workspace:${id}`),
        fc.string({ minLength: 1 }),
        { maxKeys: 3 }
      ),
      pending: fc.uniqueArray(
        fc.record({
          id: idArb,
          method: fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE'),
          path: idArb.map((id) => `/api/events/${id}`),
          sent: fc.boolean(),
        }),
        { selector: (c) => c.id, maxLength: 5 }
      ),
      rejections: fc.uniqueArray(
        fc.record({
          id: idArb,
          method: fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE'),
          path: idArb.map((id) => `/api/expenses/${id}`),
          reason: fc.constantFrom('Too large', 'Not found'),
          sent: fc.boolean(),
        }),
        { selector: (r) => r.id, maxLength: 3 }
      ),
      problems: fc.array(
        fc.record({
          scope: idArb.map(Scope.workspace),
          objectType: fc.constantFrom('event', 'hologram'),
          id: idArb,
          error: fc.constant('apply failed'),
        }),
        { maxLength: 2 }
      ),
      connectionHistory: fc.array(
        fc.record({
          at: fc.nat(),
          event: fc.constantFrom(
            'connecting',
            'connected',
            'disconnected',
            'stalled'
          ),
          cause: fc.constantFrom('connect', 'closed 1006', 'no pong'),
        }),
        { maxLength: 5 }
      ),
      corrections: fc.nat({ max: 20 }),
      overwrites: fc.nat({ max: 20 }),
    })
    .map((state): SyncDiagnostics => {
      let mutationId = 0
      const number = (sent: boolean) => (sent ? ++mutationId : undefined)
      const rejections = state.rejections.map((r, index) => ({
        id: r.id,
        method: r.method,
        path: r.path,
        reason: r.reason,
        rejectedAt: index + 1,
        mutationId: number(r.sent),
      }))
      const pending = state.pending.map((c) => {
        const sent = number(c.sent)
        return {
          id: c.id,
          method: c.method,
          path: c.path,
          state: sent === undefined ? ('queued' as const) : ('sent' as const),
          attempts: 0,
          stuck: false,
          mutationId: sent,
        }
      })
      return {
        generatedAt: '2026-12-14T00:00:00.000Z',
        protocolVersion: PROTOCOL_VERSION,
        appVersion: 'development',
        gitSha: state.gitSha,
        connection: 'offline',
        lastContactAt: state.lastContactAt,
        roundTripMs: state.roundTripMs,
        hasSynced: state.hasSynced,
        possiblyStale: state.problems.length > 0,
        storageAtRisk: state.storageAtRisk,
        clientId: state.clientId,
        cursors: state.cursors,
        pending,
        awaitingConfirmation: 0,
        rejections,
        problems: state.problems,
        connectionHistory: state.connectionHistory,
        counts: {
          corrections: state.corrections,
          overwrites: state.overwrites,
          rejections: rejections.length,
        },
      }
    })

  it('[SYNC-G-806 property] gives back the snapshot it loaded', async () => {
    await fc.assert(
      fc.property(snapshotArb, async (snapshot) => {
        await freshStores()
        await loadDiagnostics(snapshot)

        expect(withoutTime(useSyncStatusStore().diagnostics())).toEqual(
          withoutTime(snapshot)
        )
      }),
      { numRuns: 30 }
    )
  }, 30_000)
})
