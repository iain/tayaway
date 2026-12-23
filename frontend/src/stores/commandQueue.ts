import { ref, toRaw } from 'vue'
import { defineStore } from 'pinia'
import {
  rawApi,
  type ApiError,
  type ApiResponse,
  type MutationOptions,
  type SyncMutationHeaders,
} from '@/api/client'
import { deletesSomethingGone } from '@/api/deletesSomethingGone'
import { isNetworkError } from '@/api/networkError'
import { processPoolResponse } from '@/api/processPoolResponse'
import { Scope } from '@/api/scope'
import {
  addCommand,
  removeCommand,
  getPendingCommands,
  getCommand,
  setNotBefore,
  assignMutationId,
  currentClientId,
  ensureClientId,
  addRejection,
  removeRejection,
  getRejections,
  type Rejection,
  count as dbCount,
  clearAll,
  type OptimisticRef,
  type StoredCommand,
} from '@/api/commandDb'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { STORAGE_NAMES } from '@/api/storageNames'
import { onSyncApplied, type SyncApplied } from '@/api/syncEvents'
import { tabCoordinator, type TabMessage } from '@/api/tabCoordinator'
import { reportSyncEvent } from '@/api/syncReporter'
import { useAuthStore } from './auth'
import { useWebSocketStore } from './websocket'
import { activeScopeId } from '@/api/activeScope'
import { EarlierSessionError, watchForSessionChange } from '@/api/signIns'
import { useObjectPoolStore } from './objectPool'

export class CommandQueuedError extends Error {
  constructor() {
    super('Command queued for later execution')
    this.name = 'CommandQueuedError'
  }
}

// Failures where the command should stay queued for a later retry. A resend
// carries the same mutation number, so retrying is safe even when the
// original request reached the server (SYNC-G-102).
function isRetryableError(e: unknown): boolean {
  if (isNetworkError(e)) return true
  // Gateway errors are what a deploy window looks like from the client —
  // the backend is restarting behind the proxy and will be back shortly.
  // 429 is overload, never a verdict on the command (SYNC-G-104).
  if ([429, 502, 503, 504].includes(statusOf(e) as number)) {
    return true
  }
  // The session before this one was refused; this one hasn't been asked yet
  if (e instanceof EarlierSessionError) {
    return true
  }
  // Any other answer carrying Retry-After is the server saying "not yet".
  // A 409 without it is a real conflict.
  return retryAfterMsOf(e) !== undefined
}

function retryAfterMsOf(e: unknown): number | undefined {
  return (e as { retryAfterMs?: number } | null | undefined)?.retryAfterMs
}

// The HTTP status a failed request was answered with, if it got an answer
function statusOf(e: unknown): unknown {
  return (e as { status?: unknown } | null | undefined)?.status
}

function isAuthError(e: unknown): boolean {
  return statusOf(e) === 401
}

// 426: the server no longer supports this client's protocol version. The
// API client already switched into the update-required flow (blocking
// overlay + forced SW update + reload); commands stay queued untouched so
// initialize() re-drains them on the new version. No self-retry either —
// it would keep 426ing until the reload anyway.
function isUpdateRequiredError(e: unknown): boolean {
  return statusOf(e) === 426
}

// Undo the optimistic state a permanently-failed replay left in the pool.
// Without this the UI keeps showing a change the server rejected: temp
// creates survive every full sync (tempObjectIds preserves them) and
// "newer than server" overlays survive replaceScope and restarts.
function rollbackOptimistic(ref: OptimisticRef): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    pool.cascadeRemove(ref.objectType, ref.objectId)
  } else if (ref.kind === 'update') {
    pool.removePending(ref.pendingId)
  } else {
    pool.restore(ref.removed)
  }
}

// The server's message for a rejection, or a generic one
export function reasonOf(error: unknown): string {
  let reason = 'The server refused this change.'
  const message = (error as { message?: unknown } | null | undefined)?.message
  if (message) reason = String(message)
  const conflictBy = (error as { conflictBy?: unknown } | null)?.conflictBy
  if (typeof conflictBy === 'string') {
    reason = `${reason} (${conflictBy} changed it first)`
  }
  return reason
}

// Types the screen calls something other than their code name
const SCREEN_NAMES: Record<string, string> = { taskAlert: 'reminder' }

function humanObjectType(type: string): string {
  const screenName = SCREEN_NAMES[type]
  if (screenName) {
    return screenName
  } else {
    // camelCase → spaced lowercase: taskItem → "task item"
    return type.replace(/([A-Z])/g, ' $1').toLowerCase()
  }
}

// Human label for one rolled-back ref.
function labelForRef(ref: OptimisticRef): string | null {
  const type =
    ref.kind === 'destroy' ? ref.removed[0]?.object.objectType : ref.objectType
  return type ? humanObjectType(type) : null
}

// What the user calls an object: its name, or the text that stands in for one
function nameOf(object: object | undefined): string | null {
  const fields = object as
    { name?: unknown; content?: unknown; description?: unknown } | undefined
  for (const value of [fields?.name, fields?.content, fields?.description]) {
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return null
}

function nameForRef(ref: OptimisticRef): string | null {
  if (ref.kind === 'destroy') {
    return nameOf(ref.removed[0]?.object)
  } else {
    return nameOf(useObjectPoolStore().get(ref.objectType, ref.objectId))
  }
}

// A failed or waiting command's object, in words the user knows it by:
// its type and, when it has one, its name (SYNC-S-009)
function describeTarget(refs: OptimisticRef[]): string | null {
  const label = labelForRefs(refs)
  const named = refs.map(nameForRef).find((name) => name !== null)
  if (label && named) {
    return `${label} “${named}”`
  } else {
    return label
  }
}

// A command's rollback refs as an array (composite linkages already are one).
function optimisticRefs(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): OptimisticRef[] {
  if (optimistic === undefined) return []
  return Array.isArray(optimistic) ? optimistic : [optimistic]
}

// Human label for a failed command: the first labelable of its refs.
export function labelForRefs(refs: OptimisticRef[]): string | null {
  for (const ref of refs) {
    const label = labelForRef(ref)
    if (label) return label
  }
  return null
}

// Ids of the objects a command's destroy refs removed. While the command is
// queued, these are suppressed in the pool so full syncs can't resurrect
// the deleted objects before the replay lands.
function destroyedIdsOf(refs: OptimisticRef[]): string[] {
  return refs
    .filter(
      (ref): ref is Extract<OptimisticRef, { kind: 'destroy' }> =>
        ref.kind === 'destroy'
    )
    .flatMap((ref) => ref.removed.map((entry) => entry.object.id))
}

// The command was confirmed, and its response already brought the server
// state in: its pending overlays have done their job (SYNC-G-403).
function confirmOptimistic(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): void {
  const pool = useObjectPoolStore()
  for (const ref of optimisticRefs(optimistic)) {
    // Stryker disable next-line ConditionalExpression: other refs carry no pending id, and confirmPending ignores a missing one
    if (ref.kind === 'update') {
      pool.confirmPending(ref.pendingId)
    }
  }
}

// Pending overlays every stored command still links to
function pendingIdsOf(commands: StoredCommand[]): Set<string> {
  const ids = new Set<string>()
  for (const command of commands) {
    for (const ref of optimisticRefs(command.optimistic)) {
      // Stryker disable next-line ConditionalExpression: an id that is no overlay's keeps nothing
      if (ref.kind === 'update') ids.add(ref.pendingId)
    }
  }
  return ids
}

// A queued create whose object the pool cache no longer holds, shown again
// from its command (SYNC-G-101), filed where it was or where it derives
function showLostCreate(ref: Extract<OptimisticRef, { kind: 'create' }>): void {
  const pool = useObjectPoolStore()
  if (ref.object && !pool.get(ref.objectType, ref.objectId)) {
    const scopes = ref.scopes ?? [undefined]
    for (const scope of scopes) {
      pool.set(ref.object, { scope })
    }
  }
}

// A queued update whose overlay the pool cache no longer holds, shown again
// from its command (SYNC-G-101)
function showLostUpdate(ref: Extract<OptimisticRef, { kind: 'update' }>): void {
  const pool = useObjectPoolStore()
  if (ref.overlay && !pool.hasPendingUpdate(ref.pendingId)) {
    pool.addPending(
      ref.objectType,
      ref.objectId,
      ref.overlay.changes,
      ref.overlay.intent,
      ref.pendingId
    )
  }
}

// What a queued command did, shown again on start: tempObjectIds is
// in-memory, so without the temp mark the next (reconciliation) full sync
// would drop a create that is still waiting to replay. The mark carries
// the number the create was sent with, if it was (SYNC-G-304).
function showStored(ref: OptimisticRef, mutationId: number | null): void {
  const pool = useObjectPoolStore()
  if (ref.kind === 'create') {
    showLostCreate(ref)
    pool.markTemp(ref.objectId, mutationId)
  } else if (ref.kind === 'update') {
    showLostUpdate(ref)
  } else {
    // Suppress until the replay resolves, so a reconciliation full
    // sync can't resurrect objects whose delete is still queued. The
    // cache is written behind the pool, so it can still hold them.
    pool.markPendingDestroy(ref.removed.map((entry) => entry.object.id))
    for (const entry of ref.removed) {
      pool.remove(entry.object.objectType, entry.object.id)
    }
  }
}

function clearPendingDestroysFor(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): void {
  useObjectPoolStore().clearPendingDestroy(
    destroyedIdsOf(optimisticRefs(optimistic))
  )
}

// Only claim "undone" for changes that actually had a rollback linkage —
// commands enqueued outside useMutation manage their own optimistic state
// and nothing here reconciles them.
export function replayFailureMessage(
  rolledBack: (string | null)[],
  unlinked: number
): string {
  const total = rolledBack.length + unlinked
  if (unlinked === 0) {
    if (total === 1) {
      const label = rolledBack[0]
      return label
        ? `Your offline ${label} change couldn't be saved and was undone.`
        : "An offline change couldn't be saved and was undone."
    }
    return `${total} offline changes couldn't be saved and were undone.`
  }
  if (rolledBack.length === 0) {
    return total === 1
      ? "An offline change couldn't be saved."
      : `${total} offline changes couldn't be saved.`
  }
  return `${total} offline changes couldn't be saved; ${rolledBack.length} ${
    rolledBack.length === 1 ? 'was' : 'were'
  } undone.`
}

// What a queued command is sent with: always numbered
type SendOptions = MutationOptions & { syncMutation: SyncMutationHeaders }

export type MutationState = 'queued' | 'sent' | 'confirmed' | 'rejected'

export interface PendingSummary {
  id: string
  label: string | null
  method: StoredCommand['method']
  path: string
  state: MutationState
  attempts: number
  // Kept failing with temporary errors; still queued (SYNC-G-110)
  stuck: boolean
  // Waiting out an undo window
  held: boolean
  // Not certain until confirmed (SYNC-G-508)
  contested: boolean
  // Its number once sent, for tracing it on the server (SYNC-G-1104)
  mutationId?: number
  // The object it changes, when it has a rollback linkage
  objectType?: string
  objectId?: string
}

const STUCK_AFTER_ATTEMPTS = 5
const STUCK_AFTER_MS = 2 * 60 * 1000

// How long a confirmed request may wait for the sync message that includes
// it before the scope is pulled again (SYNC-G-407); after a second wait the
// change is taken as confirmed, so nothing stays pending for ever.
const CONFIRMATION_WAIT_MS = 10_000

// Backoff for replays that fail while the WebSocket stays healthy. Without
// a self-scheduled retry, a command queued by a fetch blip too short to
// drop the socket sits in IndexedDB until the next reconnect or app
// restart — the only other processQueue triggers.
const BASE_RETRY_DELAY_MS = 5_000
const MAX_RETRY_DELAY_MS = 60_000
const MIN_RETRY_DELAY_MS = 1_000
// Spread on top of a server's Retry-After, so clients told the same reset
// time don't all come back at that instant.
const RETRY_AFTER_SPREAD_MS = 1_000

// "Full jitter": anywhere up to the backoff, so clients that failed
// together (a deploy) don't retry together (SYNC-G-1108).
function jittered(backoffMs: number): number {
  return Math.max(MIN_RETRY_DELAY_MS, Math.random() * backoffMs)
}

function retryDelay(backoffMs: number, retryAfterMs: number | undefined) {
  if (retryAfterMs === undefined) {
    return jittered(backoffMs)
  }
  return retryAfterMs + Math.random() * RETRY_AFTER_SPREAD_MS
}

// Stryker disable next-line StringLiteral: the id only names the store in devtools
export const useCommandQueueStore = defineStore('commandQueue', () => {
  const pendingCount = ref(0)

  // Per command (SYNC-G-1008): queued (not sent yet), sent (outcome
  // unknown, or applied but not yet confirmed), confirmed or rejected
  const states = ref<Record<string, MutationState>>({})
  function setState(id: string, state: MutationState): void {
    states.value = { ...states.value, [id]: state }
  }
  function mutationState(id: string): MutationState | undefined {
    return states.value[id]
  }

  // Temporary failures per command, for SYNC-G-110
  const attempts = new Map<string, { count: number; firstAt: number }>()
  // Offline every send fails: that is being offline, which the status
  // already shows, not a change that can't get through
  function failedAttempt(id: string): void {
    if (!isOnline() || !navigator.onLine) return
    const seen = attempts.get(id)
    const count = (seen?.count ?? 0) + 1
    attempts.set(id, { count, firstAt: seen?.firstAt ?? Date.now() })
    if (count === STUCK_AFTER_ATTEMPTS) {
      reportSyncEvent('stuck', { attempts: count })
    }
  }
  function isStuck(id: string): boolean {
    const seen = attempts.get(id)
    if (!seen) return false
    return (
      seen.count >= STUCK_AFTER_ATTEMPTS ||
      Date.now() - seen.firstAt >= STUCK_AFTER_MS
    )
  }

  // Pending work in words (SYNC-G-1003), refreshed as the queue changes
  const pendingList = ref<PendingSummary[]>([])
  async function refreshPending(): Promise<void> {
    showPending(await getPendingCommands())
  }
  function showPending(rows: StoredCommand[]): void {
    pendingList.value = rows.map(summaryOf)
  }
  function summaryOf(
    row: Omit<StoredCommand, 'createdAt' | 'seq'>
  ): PendingSummary {
    const state = states.value[row.id] ?? unsentState(row)
    setState(row.id, state)
    const target = optimisticRefs(row.optimistic).find(
      (ref) => ref.kind !== 'destroy'
    ) as { objectType: string; objectId: string } | undefined
    return {
      contested: row.contested === true,
      objectType: target?.objectType,
      objectId: target?.objectId,
      id: row.id,
      label: describeTarget(optimisticRefs(row.optimistic)),
      method: row.method,
      path: row.path,
      state,
      attempts: attempts.get(row.id)?.count ?? 0,
      stuck: isStuck(row.id),
      held: isHeld(row),
      mutationId: row.mutationId,
    }
  }

  // A command is listed as soon as it is stored and unlisted as soon as it
  // is removed, so the list always shows what the queue holds (SYNC-G-806)
  function listQueued(command: Omit<StoredCommand, 'createdAt' | 'seq'>): void {
    pendingList.value = [...pendingList.value, summaryOf(command)]
  }
  async function removeQueued(id: string): Promise<void> {
    await removeCommand(id)
    pendingList.value = pendingList.value.filter((row) => row.id !== id)
  }

  // The current flush, measured against the commands there were when it
  // started (SYNC-G-1011); null when nothing is being sent
  const progress = ref<{ total: number; done: number } | null>(null)
  function advanceProgress(): void {
    // Stryker disable next-line ConditionalExpression: only a drain advances it, and a drain sets it first
    if (progress.value) {
      progress.value = { ...progress.value, done: progress.value.done + 1 }
    }
  }
  // Rejected commands the user hasn't acknowledged yet, oldest first
  const rejections = ref<Rejection[]>([])

  async function recordRejection(
    command: {
      id: string
      method: StoredCommand['method']
      path: string
      body?: unknown
      optimistic?: OptimisticRef | OptimisticRef[]
      mutationId?: number
      workspaceId?: string | null
      contested?: boolean
    },
    error: unknown
  ): Promise<void> {
    const refs = optimisticRefs(command.optimistic)
    const target = refs.find((r) => r.kind !== 'destroy') as
      { objectType: string; objectId: string } | undefined
    // Only a single, certain update can be retried as the change it was;
    // anything else goes again as the request it was
    let update: Extract<OptimisticRef, { kind: 'update' }> | undefined
    const only = refs[0]
    if (refs.length === 1 && only?.kind === 'update' && !command.contested) {
      update = only
    }
    const rejection: Rejection = {
      id: command.id,
      label: describeTarget(refs),
      reason: reasonOf(error),
      method: command.method,
      path: command.path,
      body: command.body,
      objectType: target?.objectType,
      objectId: target?.objectId,
      mutationId: command.mutationId,
      workspaceId: command.workspaceId,
      contested: command.contested,
      rejectedAt: Date.now(),
      changes: update?.overlay?.changes,
      base: update?.base,
    }
    // A crash between storing a rejection and removing its command makes
    // the next start reject it again; the store keeps one per id too
    const others = rejections.value.filter((r) => r.id !== command.id)
    rejections.value = [...others, rejection]
    // For operators: codes only, never the reason or the request
    const details: Record<string, string | number> = { method: command.method }
    const status = statusOf(error)
    if (typeof status === 'number') details.status = status
    if (target) details.objectType = target.objectType
    reportSyncEvent('rejection', details)
    try {
      await addRejection(rejection)
    } catch {
      // Still shown for this session; only the reload survival is lost
    }
  }

  async function acknowledgeRejection(id: string): Promise<void> {
    rejections.value = rejections.value.filter((r) => r.id !== id)
    await removeRejection(id)
    tabs.post({ type: 'changed' })
  }

  // Sends the rejected request again, as a new mutation after every
  // existing one (SYNC-G-401)
  async function retryRejection(id: string): Promise<void> {
    const rejection = rejections.value.find((r) => r.id === id)
    if (!rejection) return
    try {
      // Unwrapped: the stored rejection is reactive, which IndexedDB can't
      // store. Put away once the new command is stored, not before: a
      // retry this device can't store keeps it.
      await enqueue(
        rejection.method,
        rejection.path,
        toRaw(rejection.body),
        undefined,
        {
          contested: rejection.contested,
          workspaceId: rejection.workspaceId,
          onStored: () => void acknowledgeRejection(id),
        }
      )
    } catch (e) {
      if (!(e instanceof CommandQueuedError)) throw e
    }
  }
  const isProcessing = ref(false)
  // Stryker disable next-line BooleanLiteral: every pass resets it before reading it
  const retryRequested = ref(false)
  // True while a backoff retry is armed — surfaced so the pending-changes
  // pill can show queued work even when the socket looks healthy.
  const retryScheduled = ref(false)

  // Requests the server applied whose changes haven't yet arrived through
  // the sync stream, by mutation number
  type Awaiting = {
    commandId: string
    scopes: Set<string>
    optimistic: OptimisticRef | OptimisticRef[] | undefined
    timer: ReturnType<typeof setTimeout> | undefined
  }
  const awaitingConfirmation = new Map<number, Awaiting>()

  // Ends a request's pending state once server state including it has
  // arrived for every scope it changed that this client follows. Scopes it
  // doesn't follow never arrive, so they don't count.
  function awaitConfirmation(
    commandId: string,
    response: ApiResponse<unknown>,
    options: SendOptions,
    optimistic: OptimisticRef | OptimisticRef[] | undefined
  ): void {
    const websocket = useWebSocketStore()
    const mutationId = options.syncMutation.mutationId
    // Stryker disable next-line ArrayDeclaration: a made-up scope is never followed
    const scopes = (response.syncScopes ?? []).filter(
      (scope) =>
        websocket.follows(scope) && !alreadyConfirmed(scope, mutationId)
    )
    if (scopes.length === 0) {
      markConfirmed(commandId, optimistic)
    } else {
      const awaiting: Awaiting = {
        commandId,
        scopes: new Set(scopes),
        optimistic,
        timer: undefined,
      }
      awaiting.timer = setTimeout(
        () => confirmationLate(mutationId, awaiting, 1),
        CONFIRMATION_WAIT_MS
      )
      awaitingConfirmation.set(mutationId, awaiting)
      countAwaiting()
    }
  }

  // A wait that runs out while the socket is down starts again: the
  // reconnect's pulls bring the confirming message, and until then the
  // change stays marked as not yet confirmed.
  function confirmationLate(
    mutationId: number,
    awaiting: Awaiting,
    waits: number
  ): void {
    if (!isOnline()) {
      awaiting.timer = setTimeout(
        () => confirmationLate(mutationId, awaiting, waits),
        CONFIRMATION_WAIT_MS
      )
    } else if (waits === 1) {
      // A scope left since (a workspace switch) never confirms it, and
      // pulling it would follow it again
      const websocket = useWebSocketStore()
      for (const scope of awaiting.scopes) {
        if (!websocket.follows(scope)) awaiting.scopes.delete(scope)
      }
      if (awaiting.scopes.size === 0) {
        endAwaiting(mutationId, awaiting)
      } else {
        for (const scope of awaiting.scopes) {
          websocket.pullScope(scope)
        }
        awaiting.timer = setTimeout(
          () => confirmationLate(mutationId, awaiting, 2),
          CONFIRMATION_WAIT_MS
        )
      }
    } else {
      // Stryker disable next-line CallExpression: logging only
      console.warn(
        // Stryker disable next-line StringLiteral: log text
        `[CommandQueue] No sync message included mutation ${mutationId}; ending its pending state`
      )
      endAwaiting(mutationId, awaiting)
    }
  }

  function endAwaiting(mutationId: number, awaiting: Awaiting): void {
    clearTimeout(awaiting.timer)
    awaitingConfirmation.delete(mutationId)
    markConfirmed(awaiting.commandId, awaiting.optimistic)
    countAwaiting()
  }

  function markConfirmed(
    commandId: string,
    optimistic: OptimisticRef | OptimisticRef[] | undefined
  ): void {
    confirmOptimistic(optimistic)
    setState(commandId, 'confirmed')
    announce('confirmed', optimistic)
  }

  // How many applied requests still wait for their confirming sync message
  const awaitingCount = ref(0)
  function countAwaiting(): void {
    awaitingCount.value = awaitingConfirmation.size
  }

  // The highest mutation each scope's sync messages included. The poke
  // follows the commit, so that message can arrive before the response.
  // This client's mutations apply in order, so a later one's state
  // includes every earlier one's.
  const confirmedUpTo = new Map<string, number>()

  function alreadyConfirmed(scope: string, mutationId: number): boolean {
    return (confirmedUpTo.get(scope) ?? 0) >= mutationId
  }

  // The scopes whose sync messages already include the request, so hold
  // newer state than its response
  function overtakenFor(options: SendOptions): (scope: string) => boolean {
    const mutationId = options.syncMutation.mutationId
    return (scope) => alreadyConfirmed(scope, mutationId)
  }

  function confirmFromSync(event: SyncApplied): void {
    confirmedUpTo.set(
      event.scope,
      Math.max(
        confirmedUpTo.get(event.scope) ?? 0,
        event.confirmedUpTo ?? 0,
        ...event.confirmedMutations
      )
    )
    for (const [mutationId, awaiting] of awaitingConfirmation) {
      const inReset = event.reset && alreadyConfirmed(event.scope, mutationId)
      if (inReset || event.confirmedMutations.includes(mutationId)) {
        awaiting.scopes.delete(event.scope)
      }
      if (awaiting.scopes.size === 0) {
        endAwaiting(mutationId, awaiting)
      }
    }
  }
  onSyncApplied(confirmFromSync)

  // OQ-7: only the sending tab sends; the others queue, tell it, and hear
  // back how their commands ended (SYNC-G-901)
  const tabs = tabCoordinator()
  tabs.onBecomeSender(() => void processQueue())
  tabs.onMessage((message: TabMessage) => {
    if (message.type === 'enqueued') {
      if (tabs.isSender()) void processQueue()
    } else if (message.type === 'changed') {
      void resyncPendingCount()
      void refreshPending()
      void getRejections().then((stored) => (rejections.value = stored))
    } else if (message.outcome === 'confirmed') {
      confirmOptimistic(message.optimistic as OptimisticRef | OptimisticRef[])
    } else {
      const refs = optimisticRefs(
        message.optimistic as OptimisticRef | OptimisticRef[]
      )
      for (const ref of refs) rollbackOptimistic(ref)
      clearPendingDestroysFor(refs)
    }
  })

  function announce(
    outcome: 'confirmed' | 'rejected',
    optimistic: OptimisticRef | OptimisticRef[] | undefined
  ): void {
    tabs.post({ type: 'outcome', outcome, optimistic })
  }

  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  let retryDelayMs = BASE_RETRY_DELAY_MS

  // A working, authenticated WebSocket is the only reliable "we are online"
  // signal. navigator.onLine returns true on captive portals, dead WiFi, and
  // any network that dropped without the OS noticing, so we can't trust it.
  // Reconnecting the WS already triggers processQueue() from the websocket
  // store's handleAuthenticated callback, so we don't need separate online
  // listeners here.
  function isOnline(): boolean {
    return useWebSocketStore().state === 'authenticated'
  }

  // Arm a retry for queued commands. Only while the socket is up — when it
  // is down, the reconnect's processQueue trigger covers replay, and a
  // timer would just burn failed fetches. The same holds when the socket
  // dropped after the retry was armed.
  function scheduleRetry(retryAfterMs?: number): void {
    if (retryTimer !== undefined) return
    if (!isOnline()) return
    retryScheduled.value = true
    retryTimer = setTimeout(
      () => {
        retryTimer = undefined
        retryScheduled.value = false
        if (isOnline()) {
          void processQueue()
        }
      },
      retryDelay(retryDelayMs, retryAfterMs)
    )
    retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS)
  }

  function clearRetry(): void {
    clearTimeout(retryTimer)
    retryTimer = undefined
    retryScheduled.value = false
    retryDelayMs = BASE_RETRY_DELAY_MS
  }

  // Drain again when the earliest held command's window closes.
  function scheduleRelease(commands: StoredCommand[]): void {
    const now = Date.now()
    const held = commands
      .map((c) => c.notBefore ?? 0)
      .filter((notBefore) => notBefore > now)
    clearTimeout(releaseTimer)
    releaseTimer = undefined
    if (held.length > 0) {
      releaseTimer = setTimeout(
        () => {
          releaseTimer = undefined
          void processQueue()
        },
        Math.min(...held) - now
      )
    }
  }

  function unsentState(
    command: Pick<StoredCommand, 'mutationId'>
  ): MutationState {
    if (command.mutationId) {
      return 'sent'
    }
    return 'queued'
  }

  function isHeld(command: Pick<StoredCommand, 'notBefore'>): boolean {
    return (command.notBefore ?? 0) > Date.now()
  }

  // When each held command's window closes. A drain skips them until then,
  // so they don't keep a new change from going straight out either.
  // heldCount forgets windows that have closed.
  const heldUntil = new Map<string, number>()

  function heldCount(): number {
    const now = Date.now()
    for (const [commandId, notBefore] of heldUntil) {
      if (notBefore <= now) heldUntil.delete(commandId)
    }
    return heldUntil.size
  }

  // Store a command now and send it after `delayMs`, unless cancelHeld
  // takes it back first. onStored works as in enqueue.
  async function hold(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    delayMs: number,
    body?: unknown,
    optimistic?: OptimisticRef | OptimisticRef[],
    queueOptions: { onStored?: () => void } = {}
  ): Promise<string> {
    const command = {
      method,
      path,
      body,
      workspaceId: activeScopeId(),
      optimistic,
      protocolVersion: PROTOCOL_VERSION,
      issuerUserId: issuer(),
      notBefore: Date.now() + delayMs,
    }
    const commandId = await addCommand(command)
    listQueued({ ...command, id: commandId })
    heldUntil.set(commandId, Date.now() + delayMs)
    pendingCount.value++
    setState(commandId, 'queued')
    queueOptions.onStored?.()
    useObjectPoolStore().markPendingDestroy(
      destroyedIdsOf(optimisticRefs(optimistic))
    )
    scheduleRelease(await getPendingCommands())
    if (!tabs.isSender()) tabs.post({ type: 'enqueued' })
    return commandId
  }

  // True when the held command was taken back before anything sent it.
  // Once its window closes a drain may have sent it, so it stays.
  async function cancelHeld(commandId: string): Promise<boolean> {
    const command = await getCommand(commandId)
    if (command === undefined || !isHeld(command)) {
      return false
    }
    await removeQueued(commandId)
    heldUntil.delete(commandId)
    pendingCount.value--
    clearPendingDestroysFor(command.optimistic)
    return true
  }

  // Its undo is let go of before its window closed: the toast went, so the
  // command goes now rather than at the window's end
  async function releaseHeld(commandId: string): Promise<void> {
    const command = await getCommand(commandId)
    if (command !== undefined && isHeld(command)) {
      const now = Date.now()
      await setNotBefore(commandId, now)
      heldUntil.set(commandId, now)
      scheduleRelease(await getPendingCommands())
      void processQueue()
    }
  }

  async function initialize(): Promise<void> {
    const sessionChangedSince = watchForSessionChange()
    const storedRejections = await getRejections()
    // Else it isn't this user's to show any more, and a new sign-in reads it
    if (!sessionChangedSince()) {
      const knownClientId = await startingClientId()
      // Last, so that nothing is queued between reading and showing them
      const stored = await getPendingCommands()
      if (!sessionChangedSince()) {
        rejections.value = storedRejections
        if (knownClientId) useWebSocketStore().setClientId(knownClientId)
        await showAndSend(stored)
      }
    }
  }

  // Made before the first change, so that the server knows every tab, also
  // one that never sends: a forced reset by version goes by client
  // (SYNC-G-805). A full disk must not keep the app from starting.
  async function startingClientId(): Promise<string | undefined> {
    try {
      return await ensureClientId()
    } catch (error) {
      console.error('Could not store a client ID:', error)
      return currentClientId()
    }
  }

  async function showAndSend(stored: StoredCommand[]): Promise<void> {
    const commands = await sendableCommands(stored)
    pendingCount.value = commands.length
    for (const command of commands) {
      heldUntil.set(command.id, command.notBefore ?? 0)
    }

    // An overlay whose command is gone (confirmed or rejected while its
    // overlay write was still debounced, then a reload) would never end.
    useObjectPoolStore().retainPending(pendingIdsOf(commands))
    for (const command of commands) {
      for (const ref of optimisticRefs(command.optimistic)) {
        // Showing it is a courtesy: the command is sent either way, and a
        // start that stopped here would leave the app offline
        try {
          showStored(ref, command.mutationId ?? null)
        } catch (error) {
          console.error('Could not show a queued change:', error)
          reportSyncEvent('unhandled', { messageType: 'queued_command' })
        }
      }
    }
    // Listed before the drain that follows ends (SYNC-G-508)
    showPending(commands)

    if (pendingCount.value > 0) {
      void processQueue()
    }
  }

  // Commands an older protocol queued are reported instead of sent: they
  // carry no mutation numbers, so the server couldn't tell whether one
  // already reached it (SYNC-G-807)
  async function sendableCommands(
    commands: StoredCommand[]
  ): Promise<StoredCommand[]> {
    const sendable: StoredCommand[] = []
    for (const command of commands) {
      if ((command.protocolVersion ?? 0) >= OLDEST_SENDABLE_PROTOCOL_VERSION) {
        sendable.push(command)
      } else {
        await recordRejection(command, new Error(OLDER_VERSION_REASON))
        await removeQueued(command.id)
      }
    }
    return sendable
  }

  // For operators: how many changes wait, and how long the oldest has
  // (SYNC-G-1101)
  async function reportBacklog(): Promise<void> {
    const commands = await getPendingCommands()
    if (commands.length > 0) {
      const oldest = Math.min(...commands.map((command) => command.createdAt))
      reportSyncEvent('queue', {
        count: commands.length,
        ms: Date.now() - oldest,
      })
    }
  }

  async function resyncPendingCount(): Promise<void> {
    pendingCount.value = await dbCount()
  }

  async function clientId(): Promise<string | undefined> {
    return currentClientId()
  }

  // What IndexedDB holds, whether or not initialize() has run.
  async function storedCount(): Promise<number> {
    return dbCount()
  }

  // Rejections nobody has dismissed, as storage holds them
  async function storedRejectionCount(): Promise<number> {
    const stored = await getRejections()
    return stored.length
  }

  async function storedCommandIds(): Promise<string[]> {
    const commands = await getPendingCommands()
    return commands.map((command) => command.id)
  }

  // Rows whose direct request is still in flight. processQueue must skip
  // them: replaying one duplicates the request and double-decrements
  // pendingCount when both paths succeed.
  const inFlightCommandIds = new Set<string>()
  // Replaced by a reset: a request sent in an older session settles
  // nothing in the new one (SYNC-G-115)
  let session = {}
  // A drain asked for while a direct request was in flight runs after it
  let drainAfterInFlight = false
  // The latest mutation this client has an outcome for, acknowledged on
  // the next request so the server can forget the outcomes up to it
  let lastOutcomeMutationId: number | undefined

  async function enqueue<T>(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    optimistic?: OptimisticRef | OptimisticRef[],
    // onStored runs as soon as the command is stored, before it is sent:
    // where the caller shows the change (SYNC-G-101). workspaceId: the
    // one the change was made in, for a retry made from another.
    queueOptions: {
      contested?: boolean
      onStored?: () => void
      workspaceId?: string | null
    } = {}
  ): Promise<ApiResponse<T>> {
    let workspaceId = activeScopeId()
    if (queueOptions.workspaceId !== undefined) {
      workspaceId = queueOptions.workspaceId
    }
    // The rollback linkage is written atomically with the row — a linkage
    // registered after the fact leaves a window where a raced replay can
    // permanently fail with nothing to roll back.
    const command = {
      method,
      path,
      body,
      workspaceId,
      optimistic,
      // Stamped so a future build replaying this row after a forced update
      // knows which protocol version wrote it (see StoredCommand).
      protocolVersion: PROTOCOL_VERSION,
      issuerUserId: issuer(),
      ...(queueOptions.contested ? { contested: true } : {}),
    }
    const commandId = await addCommand(command)
    listQueued({ ...command, id: commandId })
    pendingCount.value++
    setState(commandId, 'queued')
    queueOptions.onStored?.()

    // While a destroy is unresolved, suppress its objects in the pool so a
    // full sync can't resurrect them; cleared on success or permanent
    // failure below (and by the drain for queued outcomes).
    useObjectPoolStore().markPendingDestroy(
      destroyedIdsOf(optimisticRefs(optimistic))
    )

    if (!tabs.isSender()) {
      tabs.post({ type: 'enqueued' })
      throw new CommandQueuedError()
    }

    // One command in flight at a time, in order (doc/sync/protocol-
    // redesign.md, section 3): the server treats any number at or below the
    // last one it processed as done, so a change that overtook an earlier
    // one would make the earlier one look like a duplicate. Anything
    // queued, draining or in flight goes first (SYNC-G-401).
    // A command in flight is still pending, so it counts here too.
    if (pendingCount.value - heldCount() > 1 || isProcessing.value) {
      void processQueue()
      void refreshPending()
      throw new CommandQueuedError()
    }

    inFlightCommandIds.add(commandId)
    setState(commandId, 'sent')
    // Listed while in flight too, so a contested change shows as not
    // certain until its outcome (SYNC-G-508)
    void refreshPending()
    const sentIn = session

    let options: SendOptions | undefined
    // After a 401 or a 426 nothing more goes until the user signs in again
    // or the app reloads (SYNC-G-108)
    let stopped = false
    try {
      options = await sendOptionsFor({
        id: commandId,
        optimistic,
        issuerUserId: command.issuerUserId,
      })
      const response = await executeRequest<T>(
        method,
        path,
        body,
        options,
        workspaceId,
        overtakenFor(options)
      )
      if (sentIn !== session) return response
      settled(options)
      await removeQueued(commandId)
      pendingCount.value--
      retryDelayMs = BASE_RETRY_DELAY_MS
      clearPendingDestroysFor(optimistic)
      // Stryker disable next-line CallExpression: attempts are read only for rows still queued
      attempts.delete(commandId)
      awaitConfirmation(commandId, response, options, optimistic)
      void refreshPending()
      return response
    } catch (e) {
      if (sentIn !== session) throw e
      if (isRetryableError(e)) {
        checkWhoseSession(e)
        failedAttempt(commandId)
        scheduleRetry(retryAfterMsOf(e))
        void refreshPending()
        throw new CommandQueuedError()
      }
      if (isAuthError(e)) {
        // Session expired — keep command in queue for replay after re-auth
        stopped = true
        if (!(await sessionEndedAfter401())) {
          scheduleRetry()
        }
        throw new CommandQueuedError()
      }
      if (isUpdateRequiredError(e)) {
        // Kept queued for replay after the forced update's reload
        stopped = true
        throw new CommandQueuedError()
      }
      // Server error — remove from queue and rethrow; the caller rolls the
      // optimistic state back, so the destroy suppression lifts too
      if (options) settled(options)
      // Stryker disable next-line CallExpression: attempts are read only for rows still queued
      attempts.delete(commandId)
      setState(commandId, 'rejected')
      await recordRejection(
        {
          id: commandId,
          method,
          path,
          body,
          optimistic,
          workspaceId,
          contested: queueOptions.contested,
        },
        e
      )
      clearPendingDestroysFor(optimistic)
      try {
        await removeQueued(commandId)
        pendingCount.value--
      } catch {
        // removeCommand failed — resync count from IndexedDB to avoid drift
        await resyncPendingCount()
      }
      throw e
    } finally {
      inFlightCommandIds.delete(commandId)
      if (drainAfterInFlight) {
        drainAfterInFlight = false
        if (!stopped) {
          void processQueue()
        }
      }
    }
  }

  // Numbers the command on its first send (assignMutationId keeps them
  // for every resend) and acknowledges the latest outcome this client has.
  async function sendOptionsFor(command: {
    id: string
    clientId?: string
    mutationId?: number
    optimistic?: OptimisticRef | OptimisticRef[]
    issuerUserId?: string | null
  }): Promise<SendOptions> {
    const numbers =
      command.clientId && command.mutationId
        ? { clientId: command.clientId, mutationId: command.mutationId }
        : await assignMutationId(command.id)
    // Pulls carry it, so sync messages can say what they confirm
    useWebSocketStore().setClientId(numbers.clientId)
    for (const ref of optimisticRefs(command.optimistic)) {
      if (ref.kind === 'create') {
        useObjectPoolStore().markTempSent(ref.objectId, numbers.mutationId)
      }
    }
    const options: SendOptions = {
      syncMutation: {
        ...numbers,
        ackedMutationId: lastOutcomeMutationId,
        userId: command.issuerUserId ?? queueOwner() ?? undefined,
      },
    }
    const seen = optimisticRefs(command.optimistic).find(
      // Stryker disable next-line ConditionalExpression: only an update has a base
      (ref) => ref.kind === 'update' && ref.base
    )
    if (seen?.kind === 'update' && seen.base) {
      options.syncBase = {
        objectType: seen.objectType,
        objectId: seen.objectId,
        values: await shortenedBase(seen.base),
      }
    }
    return options
  }

  function settled(options: SendOptions): void {
    lastOutcomeMutationId = options.syncMutation.mutationId
  }

  // The refusal can also be about an earlier session, which changes nothing
  // for the current one
  async function sessionEndedAfter401(): Promise<boolean> {
    const { handleSessionExpired } = await import('@/api/sessionExpired')
    try {
      return await handleSessionExpired()
    } catch (e) {
      // The change is still queued, whatever became of the rest
      console.error("[CommandQueue] Couldn't end the session:", e)
      return true
    }
  }

  // The page then starts again as whoever is signed in
  function checkWhoseSession(e: unknown): void {
    if ((e as Partial<ApiError> | null)?.refusedAsAnothers) {
      useAuthStore().checkSession()
    }
  }

  // Signing out deletes the queue, so everything goes now: commands still
  // in their undo window too, after any send already under way
  async function sendEverythingNow(): Promise<void> {
    await untilIdle()
    await processQueue({ includeHeld: true })
    await untilIdle()
  }

  async function untilIdle(): Promise<void> {
    while (isProcessing.value || inFlightCommandIds.size > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
  }

  async function processQueue(
    options: { includeHeld?: boolean } = {}
  ): Promise<void> {
    if (!tabs.isSender()) {
      tabs.post({ type: 'enqueued' })
      return
    }
    if (isProcessing.value) {
      retryRequested.value = true
      return
    }
    if (inFlightCommandIds.size > 0) {
      drainAfterInFlight = true
      return
    }
    isProcessing.value = true
    const drainedIn = session

    // Human labels of rolled-back optimistic changes plus a count of failed
    // commands that had no rollback linkage, accumulated across the whole
    // drain so the user gets one honest toast, not one per failure.
    const failedRollbacks: (string | null)[] = []
    let unlinkedFailures = 0
    // After a 401 the session is being torn down — arming a retry would
    // just hammer the API with commands that keep 401ing.
    let authFailed = false
    // After a 426 the app is about to reload into the new version — a retry
    // would keep 426ing until then.
    let updateRequiredFailed = false
    // Only arm the self-retry when this drain actually hit a retryable
    // failure; rows left behind for other reasons (in-flight direct
    // requests) don't need one.
    let sawRetryableFailure = false
    let retryAfterMs: number | undefined

    const drainStarted = Date.now()
    let sent = 0
    try {
      do {
        retryRequested.value = false
        const stored = await getPendingCommands()
        scheduleRelease(stored)
        const owner = queueOwner()
        const commands = stored.filter(
          (c) =>
            !inFlightCommandIds.has(c.id) &&
            (options.includeHeld || !isHeld(c)) &&
            (!c.issuerUserId || c.issuerUserId === owner)
        )
        // Never merged: a command that may have reached the server must be
        // resent as itself (SYNC-G-107)
        progress.value = { total: commands.length, done: 0 }
        for (const command of commands) {
          // Yield to the event loop between commands so the browser can paint
          // frames and handle user input during a long offline replay.
          await new Promise<void>((r) => setTimeout(r, 0))
          const options = await sendOptionsFor(command)
          // A reset started another session: the rest isn't its to send
          if (drainedIn !== session) break
          setState(command.id, 'sent')
          try {
            const response = await executeRequest(
              command.method,
              command.path,
              command.body,
              options,
              command.workspaceId,
              overtakenFor(options)
            )
            if (drainedIn !== session) break
            settled(options)
            clearPendingDestroysFor(command.optimistic)
            // Stryker disable next-line CallExpression: attempts are read only for rows still queued
            attempts.delete(command.id)
            awaitConfirmation(command.id, response, options, command.optimistic)
            await removeQueued(command.id)
            heldUntil.delete(command.id)
            pendingCount.value--
            retryDelayMs = BASE_RETRY_DELAY_MS
            advanceProgress()
            sent++
          } catch (e) {
            if (drainedIn !== session) break
            if (isAuthError(e)) {
              // Session expired — keep commands, redirect to login
              if (await sessionEndedAfter401()) {
                authFailed = true
              } else {
                sawRetryableFailure = true
              }
              break
            }
            if (isUpdateRequiredError(e)) {
              // Client too old — keep every row untouched; the forced
              // update reloads the app and re-drains on the new version
              updateRequiredFailed = true
              break
            }
            if (isRetryableError(e)) {
              // Still offline (or the backend is mid-deploy) — stop
              // processing; the queue replays on the next trigger.
              checkWhoseSession(e)
              sawRetryableFailure = true
              retryAfterMs = retryAfterMsOf(e)
              failedAttempt(command.id)
              break
            }
            settled(options)
            // Permanent server rejection — undo whatever optimistic state
            // the command registered and record the failure for the
            // combined toast below. Counted per command (one user change),
            // not per ref — a composite linkage still rolls back all of its
            // refs.
            advanceProgress()
            // Stryker disable next-line CallExpression: attempts are read only for rows still queued
            attempts.delete(command.id)
            setState(command.id, 'rejected')
            announce('rejected', command.optimistic)
            await recordRejection(command, e)
            const refs = optimisticRefs(command.optimistic)
            if (refs.length > 0) {
              for (const ref of refs) {
                rollbackOptimistic(ref)
              }
              clearPendingDestroysFor(refs)
              failedRollbacks.push(labelForRefs(refs))
            } else {
              unlinkedFailures++
            }
            try {
              await removeQueued(command.id)
              heldUntil.delete(command.id)
              pendingCount.value--
            } catch {
              // removeCommand failed — count will be resynced in finally block
            }
          }
        }
      } while (
        retryRequested.value &&
        drainedIn === session &&
        // A pass asked for meanwhile waits out the backoff (SYNC-G-1108)
        !sawRetryableFailure &&
        !authFailed &&
        !updateRequiredFailed
      )
    } catch {
      // Unexpected error escaped the inner loop — resync to avoid drift
    } finally {
      if (drainedIn === session) {
        await finishDrain()
      }
    }

    async function finishDrain(): Promise<void> {
      // Notify from the finally so an unexpected error later in the drain
      // can't suppress the toast for rollbacks that already happened.
      if (failedRollbacks.length > 0 || unlinkedFailures > 0) {
        try {
          const { useNotificationsStore } = await import('./notifications')
          useNotificationsStore().showError(
            replayFailureMessage(failedRollbacks, unlinkedFailures)
          )
        } catch {
          // Notifying is best-effort — never mask the drain outcome
        }
      }
      isProcessing.value = false
      progress.value = null
      if (sent > 0) {
        reportSyncEvent('replay', {
          count: sent,
          ms: Date.now() - drainStarted,
        })
      }
      await resyncPendingCount()
      await refreshPending()
      tabs.post({ type: 'changed' })
      if (pendingCount.value === 0) {
        // Fully drained — disarm any pending retry and reset the backoff
        clearRetry()
      } else if (sawRetryableFailure) {
        // A retryable failure left commands behind — make sure a retry is
        // armed; a no-op when the socket is down, since the reconnect
        // trigger covers that case.
        scheduleRetry(retryAfterMs)
      }
    }
  }

  // Deletes the queue too
  async function reset(): Promise<void> {
    $reset()
    await clearAll()
    pendingList.value = []
    rejections.value = []
  }

  function $reset(): void {
    session = {}
    inFlightCommandIds.clear()
    pendingCount.value = 0
    isProcessing.value = false
    progress.value = null
    clearTimeout(releaseTimer)
    releaseTimer = undefined
    clearRetry()
    forgetClient()
  }

  // A reset starts a new client: its mutation numbers start again at 1,
  // and nothing of the old one's is held or awaited
  function forgetClient(): void {
    heldUntil.clear()
    lastOutcomeMutationId = undefined
    confirmedUpTo.clear()
    for (const awaiting of awaitingConfirmation.values()) {
      clearTimeout(awaiting.timer)
    }
    awaitingConfirmation.clear()
    countAwaiting()
  }

  return {
    pendingCount,
    isProcessing,
    retryScheduled,
    initialize,
    storedCount,
    storedRejectionCount,
    storedCommandIds,
    clientId,
    rejections,
    acknowledgeRejection,
    retryRejection,
    mutationState,
    awaitingCount,
    pendingList,
    refreshPending,
    progress,
    enqueue,
    hold,
    cancelHeld,
    releaseHeld,
    processQueue,
    sendEverythingNow,
    reportBacklog,
    reset,
    $reset,
  }
})

// Who the queue belongs to: auth.ts keeps this marker for the signed-in
// user, and keeps it across an expired session with the queue
const QUEUE_OWNER_KEY = STORAGE_NAMES.queueOwnerKey

function queueOwner(): string | null {
  return localStorage.getItem(QUEUE_OWNER_KEY)
}

// The queue is the browser's, so another tab may have signed the user this
// page shows out, or someone else in. A change of theirs would then be sent
// as someone else's, or never. accountWatch.ts starts the page again.
function issuer(): string | null {
  const owner = queueOwner()
  const shownUserId = useAuthStore().currentUserId
  if (shownUserId && owner !== shownUserId) {
    throw new Error('Someone signed in or out in another tab')
  } else {
    return owner
  }
}

// Commands queued by an older protocol than this are reported, not sent
const OLDEST_SENDABLE_PROTOCOL_VERSION = 3

export const OLDER_VERSION_REASON =
  'Saved by an older version of the app and not sent. Send it again if you still want this change.'

// The base travels URL-encoded in a header, whose line the server caps at
// 8 KB, so a value longer than this once encoded goes as its digest: of the
// text itself, or of the JSON of any other value, such as a list
// (SyncOverwrites on the server)
const LONGEST_ENCODED_BASE_VALUE = 128

async function shortenedBase(
  base: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const shortened: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(base)) {
    const encoded = encodeURIComponent(JSON.stringify(value))
    if (encoded.length > LONGEST_ENCODED_BASE_VALUE) {
      shortened[field] = { sha256: await sha256Hex(digestedText(value)) }
    } else {
      shortened[field] = value
    }
  }
  return shortened
}

function digestedText(value: unknown): string {
  if (typeof value === 'string') {
    return value
  } else {
    return JSON.stringify(value)
  }
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

async function executeRequest<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  opts: MutationOptions,
  workspaceId: string | null | undefined,
  overtaken: (serverScope: string) => boolean
): Promise<ApiResponse<T>> {
  const sessionChangedSince = watchForSessionChange()
  let response: ApiResponse<T>
  try {
    response =
      method === 'POST'
        ? await rawApi.post<T>(path, body, opts)
        : method === 'PUT'
          ? await rawApi.put<T>(path, body, opts)
          : method === 'PATCH'
            ? await rawApi.patch<T>(path, body, opts)
            : await rawApi.delete<T>(path, opts)
  } catch (e) {
    // Failing a delete of something already gone would roll back the
    // optimistic removal and resurrect an object the user can never get
    // rid of. There is no response body to hydrate the pool from; the
    // optimistic removal already took care of the local state.
    const status = statusOf(e)
    if (deletesSomethingGone(method, status)) {
      return { data: null as T, status }
    }
    throw e
  }
  // Successful mutations hydrate the pool explicitly here instead of as a
  // hidden side effect inside the HTTP client, so rawApi stays pure and
  // the coupling is visible at the only layer that actually needs it. The
  // workspaceId snapshot from enqueue time is threaded through so a
  // workspace switch between enqueue and replay doesn't misroute the
  // response into the new workspace's scope.
  const scope = workspaceId ? Scope.workspace(workspaceId) : undefined
  if (!sessionChangedSince()) {
    processPoolResponse(response.data, scope, overtaken)
  }
  return response
}
