import { computed, ref, watch, watchEffect } from 'vue'
import { appVersion } from '@/api/appVersion'
import { defineStore } from 'pinia'
import { useWebSocketStore, type ConnectionEvent } from './websocket'
import { useCommandQueueStore, type PendingSummary } from './commandQueue'
import type { Rejection } from '@/api/commandDb'
import { useObjectPoolStore } from './objectPool'
import type { ObjectType } from '@/types/pool'
import { Scope } from '@/api/scope'
import { writeInOrder, writesDone } from '@/api/cacheWrites'
import { checkStorage as checkStorageHealth } from '@/api/storageHealth'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { STORAGE_NAMES } from '@/api/storageNames'
import { queueClosed } from '@/api/storageClosed'

// The transparency API (doc/sync/spec.md, 10xx): what the user should be
// able to see about sync, independent of screen design. Derived from the
// command queue and the WebSocket; it keeps no state of its own beyond the
// connection hold.

export type ConnectionQuality = 'connected' | 'degraded' | 'offline'

// SYNC-G-806: what a bug report carries; src/test/loadDiagnostics.ts loads
// one into a test harness
export interface SyncDiagnostics {
  generatedAt: string
  protocolVersion: number
  gitSha: string | null
  // The app build this device runs, which can trail the server's gitSha
  appVersion: string
  connection: ConnectionQuality
  lastContactAt: number | null
  roundTripMs: number | null
  hasSynced: boolean
  possiblyStale: boolean
  storageAtRisk: boolean
  clientId: string | null
  cursors: Record<string, string>
  pending: Pick<
    PendingSummary,
    'id' | 'method' | 'path' | 'state' | 'attempts' | 'stuck' | 'mutationId'
  >[]
  awaitingConfirmation: number
  rejections: Pick<
    Rejection,
    'id' | 'method' | 'path' | 'reason' | 'rejectedAt' | 'mutationId'
  >[]
  problems: { scope: Scope; objectType: string; id: string; error: string }[]
  connectionHistory: ConnectionEvent[]
  counts: { corrections: number; overwrites: number; rejections: number }
}

// OQ-12: degraded when acknowledgements are slow; back to connected only
// after a hold period, doubling on each flap up to a maximum
const SLOW_ROUND_TRIP_MS = 3_000
const HOLD_MS = 10_000
const MAX_HOLD_MS = 60_000
// A degradation within this long of the last one counts as a flap
const FLAP_WINDOW_MS = 5 * 60_000

// Stryker disable next-line StringLiteral: set at load, before a mutant is active; the spec's "remembers" test kills it
const LAST_VIEWED_KEY = STORAGE_NAMES.lastViewedKey

function readLastViewed(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(LAST_VIEWED_KEY) ?? '{}') as Record<
      string,
      number
    >
  } catch {
    return {}
  }
}

// Stryker disable next-line StringLiteral: the id only tells stores apart
export const useSyncStatusStore = defineStore('syncStatus', () => {
  const socket = useWebSocketStore()
  const queue = useCommandQueueStore()

  // What the measurements say right now, before the hold
  const measured = computed<ConnectionQuality>(() => {
    if (socket.state !== 'authenticated') return 'offline'
    const slow = (socket.roundTripMs ?? 0) > SLOW_ROUND_TRIP_MS
    if (slow || queue.retryScheduled) return 'degraded'
    return 'connected'
  })

  // Whether a change has to wait for the network now: no socket, or sends
  // failing. Without the hold that keeps a worse connection shown, since
  // a change made right after reconnecting goes out at once.
  const waitingForNetwork = computed(
    () => socket.state !== 'authenticated' || queue.retryScheduled
  )

  const connection = ref<ConnectionQuality>(measured.value)
  let holdMs = HOLD_MS
  let lastDegradedAt = -Infinity
  let holdTimer: ReturnType<typeof setTimeout> | undefined

  // Worse is shown at once (SYNC-G-1010); better only after the hold. Any
  // change of measured quality is to or from connected, so a recovery
  // always follows a worse quality, which cancelled any earlier hold.
  watch(measured, (quality) => {
    if (quality === 'connected') {
      holdTimer = setTimeout(() => {
        connection.value = 'connected'
      }, holdMs)
    } else {
      clearTimeout(holdTimer)
      const now = Date.now()
      const flapped = now - lastDegradedAt < FLAP_WINDOW_MS
      if (flapped) {
        holdMs = Math.min(holdMs * 2, MAX_HOLD_MS)
      } else {
        holdMs = HOLD_MS
      }
      lastDegradedAt = now
      connection.value = quality
    }
  })

  // When reachability returns, or the user asks, retry now rather than
  // waiting out the backoff (SYNC-G-1002)
  function retryNow(): void {
    socket.reconnect()
    void queue.processQueue()
  }

  const hasPendingChanges = computed(
    () => queue.pendingCount > 0 || queue.awaitingCount > 0
  )

  // Queued work shows when the socket is down, a replay is running or a
  // retry is armed, so normal online clicks don't flash the pill. Once up
  // it stays until nothing is pending: the queue passes through moments
  // with none of those set (between a failed drain and its retry, between
  // reconnecting and replaying), and hiding then would replay the
  // enter animation on every attempt. Failed and stuck changes always
  // show: they need the user (SYNC-G-601, SYNC-G-110).
  // Stryker disable next-line BooleanLiteral: the watchEffect sets it at once
  const showPendingPill = ref(false)
  watchEffect(() => {
    const needsUser =
      queue.rejections.length > 0 || queue.pendingList.some((c) => c.stuck)
    const queuedWorkActive =
      socket.state !== 'authenticated' ||
      queue.isProcessing ||
      queue.retryScheduled
    if (needsUser) {
      showPendingPill.value = true
    } else if (queue.pendingCount === 0) {
      showPendingPill.value = false
    } else if (queuedWorkActive) {
      showPendingPill.value = true
    }
  })

  // Might what's shown be out of date? Separate from pending changes
  // (SYNC-G-1005)
  const possiblyOutOfDate = computed(
    () =>
      connection.value === 'offline' ||
      !socket.hasSynced ||
      socket.possiblyStale
  )

  // The same, for one data set: it may be out of date offline, until it
  // has caught up on this connection, and while a change to it couldn't be
  // applied (SYNC-G-1005)
  function outOfDate(scope: Scope): boolean {
    const caughtUp = socket.caughtUpScopes.includes(scope)
    const problem = socket.syncProblems.some((p) => p.scope === scope)
    return connection.value === 'offline' || !caughtUp || problem
  }

  // Nothing pending, nothing failed, everything downloaded (SYNC-G-1009)
  const everythingSaved = computed(
    () =>
      !hasPendingChanges.value &&
      queue.rejections.length === 0 &&
      measured.value !== 'offline' &&
      !possiblyOutOfDate.value &&
      socket.isAllCaughtUp
  )

  // What is showing is up to date, and the rest is on its way
  const stillDownloading = computed(
    () =>
      measured.value !== 'offline' &&
      !possiblyOutOfDate.value &&
      !socket.isAllCaughtUp
  )

  function waitUntilSaved(): Promise<void> {
    return new Promise((resolve) => {
      if (everythingSaved.value) {
        resolve()
      } else {
        // It starts out false, so its first change is to true.
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: resolving twice does nothing
        watch(everythingSaved, () => resolve(), { once: true })
      }
    })
  }

  // When the user last looked at each object, on this device only (OQ-8);
  // localStorage, so sign-out clears it with the rest
  const lastViewed = ref<Record<string, number>>(readLastViewed())

  function markViewed(objectType: ObjectType, objectId: string): void {
    lastViewed.value = {
      ...lastViewed.value,
      [`${objectType}:${objectId}`]: Date.now(),
    }
    localStorage.setItem(LAST_VIEWED_KEY, JSON.stringify(lastViewed.value))
  }

  // SYNC-G-1001: pending changes, a failed one, or a change by someone
  // else since the user last looked
  function objectState(
    objectType: ObjectType,
    objectId: string
  ): {
    pending: boolean
    failed: boolean
    contested: boolean
    changedByOthers: boolean
    changedBy: string | null
  } {
    const pool = useObjectPoolStore()
    const change = socket.changedBy[objectId]
    const viewedAt = lastViewed.value[`${objectType}:${objectId}`] ?? 0
    const byOther = change !== undefined && change.userId !== socket.userId
    return {
      pending: pool.hasPending(objectType, objectId) || pool.isTemp(objectId),
      failed: queue.rejections.some(
        (r) => r.objectType === objectType && r.objectId === objectId
      ),
      contested: queue.pendingList.some(
        (c) =>
          c.contested && c.objectType === objectType && c.objectId === objectId
      ),
      changedByOthers: byOther && change.at > viewedAt,
      changedBy: change?.userId ?? null,
    }
  }

  // SYNC-G-806: a snapshot of sync state for a bug report (SYNC-G-1105).
  // Ids, paths and states only: never the content of a change.
  function diagnostics(): SyncDiagnostics {
    return {
      generatedAt: new Date().toISOString(),
      protocolVersion: PROTOCOL_VERSION,
      gitSha: socket.gitSha,
      appVersion: appVersion(),
      connection: connection.value,
      lastContactAt: socket.lastContactAt,
      roundTripMs: socket.roundTripMs,
      hasSynced: socket.hasSynced,
      possiblyStale: socket.possiblyStale,
      storageAtRisk: storageAtRisk.value,
      // SYNC-G-1104: the ids the server's logs, audit rows and change log
      // carry, so an operator can follow a command from this report
      clientId: socket.getClientId(),
      cursors: Object.fromEntries(socket.cursorEntries()),
      pending: queue.pendingList.map((c) => ({
        id: c.id,
        method: c.method,
        path: c.path,
        state: c.state,
        attempts: c.attempts,
        stuck: c.stuck,
        mutationId: c.mutationId,
      })),
      awaitingConfirmation: queue.awaitingCount,
      rejections: queue.rejections.map((r) => ({
        id: r.id,
        method: r.method,
        path: r.path,
        reason: r.reason,
        rejectedAt: r.rejectedAt,
        mutationId: r.mutationId,
      })),
      problems: socket.syncProblems,
      connectionHistory: socket.connectionHistory,
      // Corrections and overwrites since the app started; rejections the
      // user hasn't acknowledged yet
      counts: {
        corrections: useObjectPoolStore().corrections,
        overwrites: socket.overwrites,
        rejections: queue.rejections.length,
      },
    }
  }

  // SYNC-G-804: discard the local copy of server data and rebuild it.
  // Queued changes stay queued and replay on top (OQ-13).
  async function repair(): Promise<void> {
    const { clearAll } = await import('@/api/poolDb')
    // In this order, and between the other writes: nothing stored after the
    // cache is emptied may claim to be all there is
    socket.rebuildFromServer()
    writeInOrder(async () => {
      try {
        await clearAll()
      } catch (e) {
        // Stryker disable next-line StringLiteral: logging only
        console.warn('Failed to empty the pool cache', e)
      }
    })
    await writesDone()
  }

  // SYNC-G-105: whether offline changes might not survive on this device
  const storageAtRisk = ref(queueClosed.value)
  let healthAtRisk = false
  watch(queueClosed, (closed) => {
    storageAtRisk.value = healthAtRisk || closed
  })

  async function checkStorage(): Promise<void> {
    const health = await checkStorageHealth()
    healthAtRisk = health.atRisk
    storageAtRisk.value = healthAtRisk || queueClosed.value
    if (health.lost) {
      const { reportSyncEvent } = await import('@/api/syncReporter')
      reportSyncEvent('storage_lost', {})
      const { useNotificationsStore } = await import('./notifications')
      useNotificationsStore().showError(
        "This device deleted the app's stored data, so changes made here that hadn't been sent may be lost."
      )
    }
  }

  return {
    connection,
    waitingForNetwork,
    storageAtRisk,
    checkStorage,
    repair,
    diagnostics,
    lastContactAt: computed(() => socket.lastContactAt),
    retryNow,
    hasPendingChanges,
    showPendingPill,
    possiblyOutOfDate,
    outOfDate,
    everythingSaved,
    stillDownloading,
    waitUntilSaved,
    objectState,
    markViewed,
  }
})
