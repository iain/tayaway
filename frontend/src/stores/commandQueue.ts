import { ref, toRaw } from 'vue'
import { defineStore } from 'pinia'
import {
  rawApi,
  type ApiError,
  type ApiResponse,
  type MutationOptions,
  type SyncMutationHeaders,
} from '@/api/client'
import { writesDoneWithin } from '@/api/cacheWrites'
import { sha256Hex } from '@/api/checksum'
import { deletesSomethingGone } from '@/api/deletesSomethingGone'
import { isNetworkError, statusOf } from '@/api/networkError'
import { processPoolResponse } from '@/api/processPoolResponse'
import { Scope } from '@/api/scope'
import {
  addCommand,
  removeCommand,
  getPendingCommands,
  getPendingCommandsIn,
  getCommand,
  setNotBefore,
  setServerErrors,
  assignMutationId,
  currentClientId,
  ensureClientId,
  addRejection,
  removeRejection,
  getRejections,
  type Rejection,
  type ServerErrors,
  count as dbCount,
  clearAll,
  type OptimisticRef,
  type QueuedCommand,
  type StoredCommand,
} from '@/api/commandDb'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { STORAGE_NAMES } from '@/api/storageNames'
import { storageOwner } from '@/api/storageOwner'
import {
  emitProfileChangeAccepted,
  onSyncApplied,
  type SyncApplied,
} from '@/api/syncEvents'
import { tabCoordinator, type TabMessage } from '@/api/tabCoordinator'
import { reportSyncEvent } from '@/api/syncReporter'
import type { PoolApiResponse } from '@/types/pool'
import { useAuthStore } from './auth'
import { useWebSocketStore } from './websocket'
import { activeScopeId } from '@/api/activeScope'
import { EarlierSessionError, watchForSessionChange } from '@/api/signIns'
import { useObjectPoolStore, type RemovedEntry } from './objectPool'
import {
  acceptedProfile,
  isProfileChange,
  type SentChange,
} from './profileChanges'
import {
  idsOf,
  optimisticRefs,
  removedBy,
  showChange,
  undoChange,
} from './optimisticChanges'

type OutcomeMessage = Extract<TabMessage, { type: 'outcome' }>

export class CommandQueuedError extends Error {
  constructor() {
    super('Command queued for later execution')
    this.name = 'CommandQueuedError'
  }
}

// The device couldn't store the change, so it isn't shown and won't be sent.
// Unlike one the server refused, only the editor it was made in still has it.
export class ChangeNotStoredError extends Error {
  constructor(cause: unknown) {
    super('This device could not store the change', { cause })
    this.name = 'ChangeNotStoredError'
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
  const status = statusOf(e)
  if (status !== undefined && [429, 502, 503, 504].includes(status)) {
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

// Other than isRetryableError's. It can be passing, such as a database that
// refuses a connection, or the change itself that the server can't handle.
function isServerError(e: unknown): boolean {
  return (statusOf(e) ?? 0) >= 500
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

// The object a command changes or creates, if any
function targetOf(
  refs: OptimisticRef[]
): Exclude<OptimisticRef, { kind: 'destroy' }> | undefined {
  return refs.find((ref) => ref.kind !== 'destroy')
}

// Human label for a failed command: the first labelable of its refs.
export function labelForRefs(refs: OptimisticRef[]): string | null {
  for (const ref of refs) {
    const label = labelForRef(ref)
    if (label) return label
  }
  return null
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
      handleAnswer('confirmation', () => pool.confirmPending(ref.pendingId))
    }
  }
}

function markCreatesSent(
  optimistic: OptimisticRef | OptimisticRef[] | undefined,
  mutationId: number
): void {
  for (const ref of optimisticRefs(optimistic)) {
    if (ref.kind === 'create') {
      useObjectPoolStore().markTempSent(ref.objectId, mutationId)
    }
  }
}

function acceptDeletion(removed: RemovedEntry[]): void {
  handleAnswer('deletion', () => useObjectPoolStore().acceptDeletion(removed))
}

function undoOptimistic(
  optimistic: OptimisticRef | OptimisticRef[] | undefined
): void {
  for (const ref of optimisticRefs(optimistic)) {
    undoChange(ref)
  }
}

// Showing it is a courtesy: the command is sent either way, and a start that
// stopped here would leave the app offline
function showOptimistic(command: QueuedCommand): void {
  for (const ref of optimisticRefs(command.optimistic)) {
    try {
      showChange(ref, command.mutationId)
    } catch (error) {
      console.error('Could not show a queued change:', error)
      reportSyncEvent('unhandled', { messageType: 'queued_command' })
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

// Only claim "undone" for changes that showed something: a command without
// refs had nothing to undo
export function replayFailureMessage(
  rolledBack: (string | null)[],
  unlinked: number
): string {
  const total = rolledBack.length + unlinked
  if (unlinked === 0) {
    if (total === 1) {
      const label = rolledBack[0]
      return label
        ? `Your ${label} change couldn't be saved and was undone.`
        : "A change couldn't be saved and was undone."
    }
    return `${total} changes couldn't be saved and were undone.`
  }
  if (rolledBack.length === 0) {
    return total === 1
      ? "A change couldn't be saved."
      : `${total} changes couldn't be saved.`
  }
  return `${total} changes couldn't be saved; ${rolledBack.length} ${
    rolledBack.length === 1 ? 'was' : 'were'
  } undone.`
}

// What a queued command is sent with: always numbered
type SendOptions = MutationOptions & { syncMutation: SyncMutationHeaders }

// What became of a command that was sent: waiting and stopped keep it
// queued, and after stopped nothing more goes until the user signs in again
// or the app reloads (SYNC-G-108)
type SendResult<T> =
  | { kind: 'accepted'; response: ApiResponse<T> }
  | { kind: 'waiting'; connectionLost: boolean; retryAfterMs?: number }
  | { kind: 'stopped' }
  | { kind: 'refused'; command: QueuedCommand; error: unknown }
  | { kind: 'sessionEnded'; error: unknown }

export type MutationState = 'queued' | 'sent' | 'confirmed' | 'rejected'

export interface PendingSummary extends SentChange {
  id: string
  label: string | null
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
// A little under a minute, as a tab's turn can come early
const BACKLOG_REPORT_GAP_MS = 50_000

// How long a confirmed request may wait for the sync message that includes
// it before the scope is pulled again (SYNC-G-407); after a second wait the
// change is taken as confirmed, so nothing stays pending for ever.
const CONFIRMATION_WAIT_MS = 10_000

const CACHE_WRITE_LIMIT_MS = 1_000

// A stuck IndexedDB must not keep other tabs' outcomes from applying
const HOLD_OUTCOMES_LIMIT_MS = 5_000

// Nor the user from signing out
const START_WAIT_LIMIT_MS = 10_000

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

// How long to wait before each next try of a change the server fails on. Then
// it is refused, as it would keep every later change waiting.
const SERVER_ERROR_DELAYS_MS = [5_000, 10_000, 20_000]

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

  // Signing out deletes the queue, so nothing can wait for another try
  let isLastChance = false

  // What was counted here, for when the storage can't keep it
  const serverErrors = new Map<string, ServerErrors>()

  // How long to wait before trying again, or undefined to refuse it. Something
  // else can have sent it before it was due, which doesn't use up a try. A due
  // time that is far off comes from a clock that was set back since.
  async function delayAfterServerError(
    command: QueuedCommand,
    error: unknown
  ): Promise<number | undefined> {
    const now = Date.now()
    const { tries, dueAt } = serverErrors.get(command.id) ??
      command.serverErrors ?? { tries: 0, dueAt: now }
    const untilDue = dueAt - now
    const delay = SERVER_ERROR_DELAYS_MS[tries]
    if (!isServerError(error) || isLastChance) {
      return undefined
    } else if (untilDue > 0 && untilDue <= MAX_RETRY_DELAY_MS) {
      return untilDue
    } else if (delay === undefined) {
      return undefined
    } else {
      const spreadDelay = delay * (0.8 + 0.4 * Math.random())
      const counted = { tries: tries + 1, dueAt: now + spreadDelay }
      serverErrors.set(command.id, counted)
      try {
        await setServerErrors(command.id, counted)
      } catch (error) {
        console.error('Could not store a try of a queued change:', error)
      }
      return spreadDelay
    }
  }

  function forgetFailures(id: string): void {
    attempts.delete(id)
    serverErrors.delete(id)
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
  function summaryOf(row: QueuedCommand): PendingSummary {
    const state = states.value[row.id] ?? unsentState(row)
    setState(row.id, state)
    const target = targetOf(optimisticRefs(row.optimistic))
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
      body: row.body,
    }
  }

  // A command is listed as soon as it is stored and unlisted as soon as it
  // is removed, so the list always shows what the queue holds (SYNC-G-806)
  function listQueued(command: QueuedCommand): void {
    pendingList.value = [...pendingList.value, summaryOf(command)]
  }
  async function removeQueued(id: string): Promise<void> {
    await removeCommand(id)
    pendingList.value = pendingList.value.filter((row) => row.id !== id)
  }

  async function takeOffQueue(id: string): Promise<void> {
    await removeQueued(id)
    heldUntil.delete(id)
    pendingCount.value--
  }

  // Once the server answered. A command that can't be deleted is sent again
  // under its own number, so it isn't applied twice (SYNC-G-102).
  async function removeAnswered(id: string): Promise<void> {
    try {
      await takeOffQueue(id)
    } catch {
      // Storage that can't delete may not count either
      await resyncPendingCount().catch(() => {})
    }
  }

  // The server applied the command. Until the cache has caught up, only the
  // queued command knows after a restart what the user changed. So that goes
  // last, but a stuck cache doesn't hold up the queue.
  async function accepted(
    command: QueuedCommand,
    response: ApiResponse<unknown>,
    options: SendOptions
  ): Promise<void> {
    const { id, optimistic } = command
    const acceptedIn = session
    acceptDeletion(removedBy(optimistic))
    if (optimistic) {
      await writesDoneWithin(CACHE_WRITE_LIMIT_MS)
    }
    // Else the queue is another session's by now
    if (acceptedIn === session) {
      awaitConfirmation(id, response, options, optimistic)
      if (isProfileChange(command)) {
        handleAnswer('acceptance', () => {
          const answer = response.data as Partial<PoolApiResponse> | null
          const change = acceptedProfile(command, answer)
          tabs.post({ type: 'accepted', change })
          emitProfileChangeAccepted(change)
        })
      }
      await removeAnswered(id)
    }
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
    command: QueuedCommand,
    error: unknown
  ): Promise<void> {
    const refs = optimisticRefs(command.optimistic)
    const target = targetOf(refs)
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
      replaced: update?.replaced,
    }
    // A crash between storing a rejection and removing its command makes
    // the next start reject it again; the store keeps one per id too
    const others = rejections.value.filter((r) => r.id !== command.id)
    rejections.value = [...others, rejection]
    // For operators: codes only, never the reason or the request
    const details: Record<string, string | number> = { method: command.method }
    const status = statusOf(error)
    if (status !== undefined) details.status = status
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
    scopes: Set<Scope>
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
    const userId = useAuthStore().currentUserId
    // Stryker disable next-line ArrayDeclaration: a made-up scope is never followed
    const followed = (response.syncScopes ?? [])
      .map((named) => Scope.fromServer(named, userId))
      // Stryker disable next-line ConditionalExpression: null is never followed
      .filter((scope) => scope !== null)
      .filter((scope) => websocket.follows(scope))
    const scopes = followed.filter(
      (scope) => !alreadyConfirmed(scope, mutationId)
    )
    if (scopes.length === 0) {
      markConfirmed(commandId, mutationId, optimistic, followed.length > 0)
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
      // A scope left since (a workspace the user lost) never confirms it, and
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

  function endAwaiting(
    mutationId: number,
    awaiting: Awaiting,
    synced = false
  ): void {
    clearTimeout(awaiting.timer)
    awaitingConfirmation.delete(mutationId)
    markConfirmed(awaiting.commandId, mutationId, awaiting.optimistic, synced)
    countAwaiting()
  }

  // `synced`: this tab's sync messages include the request
  function markConfirmed(
    commandId: string,
    mutationId: number,
    optimistic: OptimisticRef | OptimisticRef[] | undefined,
    synced: boolean
  ): void {
    confirmOptimistic(optimistic)
    handleAnswer('confirmation', () => showKept(optimistic, synced))
    setState(commandId, 'confirmed')
    tabs.post({ type: 'outcome', outcome: 'confirmed', optimistic, mutationId })
  }

  // Shows what the server still has of deleted objects. That can be from
  // before the deletion, until a sync message says what became of it.
  function showKept(
    optimistic: OptimisticRef | OptimisticRef[] | undefined,
    synced: boolean
  ): void {
    const pool = useObjectPoolStore()
    const websocket = useWebSocketStore()
    const ids = idsOf(removedBy(optimistic))
    for (const scope of pool.showKeptAfterSync(ids)) {
      if (!websocket.follows(scope)) {
        pool.dropHiddenIn(scope, ids)
      } else if (!synced && isOnline()) {
        // Offline, reconnecting pulls it
        websocket.pullScope(scope)
      }
    }
    if (synced) pool.unhide(ids)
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
  const confirmedUpTo = new Map<Scope, number>()

  function alreadyConfirmed(scope: Scope, mutationId: number): boolean {
    return (confirmedUpTo.get(scope) ?? 0) >= mutationId
  }

  // The scopes whose sync messages already include the request, so hold
  // newer state than its response
  function overtakenFor(options: SendOptions): (scope: Scope) => boolean {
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
        endAwaiting(mutationId, awaiting, true)
      }
    }
    useObjectPoolStore().showSynced(event.scope)
  }
  onSyncApplied(confirmFromSync)

  // For a tab that hears only now under which number a creation was sent: the
  // sync message that includes it can have come before that
  function forgetProcessedCreates(): void {
    for (const [scope, upTo] of confirmedUpTo) {
      useObjectPoolStore().forgetProcessedCreates(scope, upTo)
    }
  }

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
    } else if (message.type === 'accepted') {
      emitProfileChangeAccepted(message.change)
    } else if (heldOutcomes) {
      heldOutcomes.messages.push(message)
      if (heldOutcomes.tookLong) applyOutcome(message)
    } else {
      applyOutcome(message)
    }
  })

  function applyOutcome(message: OutcomeMessage): void {
    const { outcome, optimistic, mutationId } = message
    if (outcome === 'confirmed') {
      if (mutationId !== undefined) {
        markCreatesSent(optimistic, mutationId)
        forgetProcessedCreates()
      }
      acceptDeletion(removedBy(optimistic))
      confirmOptimistic(optimistic)
      // The other tab has its own connection, which can be ahead
      handleAnswer('confirmation', () => showKept(optimistic, false))
    } else {
      undoOptimistic(optimistic)
    }
  }

  // What this tab hears while it reads the queue waits until it has shown
  // it: what it reads, from the cache too, can be from before these. When
  // that takes long they apply at once, and again after it.
  type HeldOutcomes = {
    messages: OutcomeMessage[]
    tookLong: boolean
    sessionChangedSince: () => boolean
  }
  let heldOutcomes: HeldOutcomes | null = null

  function holdOutcomes(): HeldOutcomes {
    heldOutcomes = {
      messages: [],
      tookLong: false,
      sessionChangedSince: watchForSessionChange(),
    }
    return heldOutcomes
  }

  function outcomesHeldNow(): HeldOutcomes | null {
    if (heldOutcomes && !heldOutcomes.sessionChangedSince()) {
      return heldOutcomes
    } else {
      return null
    }
  }

  async function showThenApply(
    held: HeldOutcomes,
    show: () => Promise<void>
  ): Promise<void> {
    const limit = setTimeout(() => {
      held.tookLong = true
      applyHeldOutcomes(held)
    }, HOLD_OUTCOMES_LIMIT_MS)
    try {
      await show()
    } finally {
      clearTimeout(limit)
      applyHeldOutcomes(held)
      if (heldOutcomes === held) {
        heldOutcomes = null
      }
    }
  }

  function applyHeldOutcomes(held: HeldOutcomes): void {
    // Else signing out or a later start replaced them
    if (heldOutcomes === held && !held.sessionChangedSince()) {
      for (const message of held.messages) {
        applyOutcome(message)
      }
    }
  }

  function announceRejected(
    optimistic: OptimisticRef | OptimisticRef[] | undefined
  ): void {
    tabs.post({ type: 'outcome', outcome: 'rejected', optimistic })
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
    // A known time replaces a guess (SYNC-G-104)
    if (retryTimer !== undefined && retryAfterMs === undefined) return
    if (!isOnline()) return
    clearTimeout(retryTimer)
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
  function scheduleRelease(commands: Pick<StoredCommand, 'notBefore'>[]): void {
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

  // What every command is stored with, whichever way it goes out
  function stamped(
    request: Omit<
      QueuedCommand,
      'id' | 'protocolVersion' | 'issuerUserId' | 'clientId' | 'mutationId'
    >
  ): Omit<QueuedCommand, 'id'> {
    return {
      ...request,
      // So a future build replaying this row after a forced update knows
      // which protocol version wrote it (see StoredCommand).
      protocolVersion: PROTOCOL_VERSION,
      issuerUserId: issuer(),
    }
  }

  // Right after a command is stored, and in one go: whatever counts or lists
  // the queue must find it complete. Not before: what the user sees must
  // survive closing the app at once (SYNC-G-101).
  function showQueued(command: QueuedCommand, onStored?: () => void): void {
    listQueued(command)
    if (command.notBefore !== undefined) {
      heldUntil.set(command.id, command.notBefore)
    }
    pendingCount.value++
    setState(command.id, 'queued')
    showOptimistic(command)
    onStored?.()
  }

  // Store a command now and send it after `delayMs`, unless cancelHeld
  // takes it back first
  async function hold(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    delayMs: number,
    body?: unknown,
    optimistic?: OptimisticRef | OptimisticRef[]
  ): Promise<string> {
    const command = stamped({
      method,
      path,
      body,
      workspaceId: activeScopeId(),
      optimistic,
      notBefore: Date.now() + delayMs,
    })
    const commandId = await addCommand(command)
    const queued = { ...command, id: commandId }
    showQueued(queued)
    await scheduleReleaseOf(queued)
    if (!tabs.isSender()) tabs.post({ type: 'enqueued' })
    return commandId
  }

  // It is stored and shown, so failing to read the others must not look like
  // failing to hold it. The drain it is released with looks at them again.
  async function scheduleReleaseOf(command: QueuedCommand): Promise<void> {
    let commands: Pick<StoredCommand, 'notBefore'>[] = [command]
    try {
      commands = await getPendingCommands()
    } catch (error) {
      console.error('Could not read the queue:', error)
    }
    scheduleRelease(commands)
  }

  // True when the held command was taken back before anything sent it.
  // Once its window closes a drain may have sent it, so it stays.
  async function cancelHeld(commandId: string): Promise<boolean> {
    const command = await getCommand(commandId)
    if (command === undefined || !isHeld(command)) {
      return false
    }
    await takeOffQueue(commandId)
    announceRejected(command.optimistic)
    undoOptimistic(command.optimistic)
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

  // While the app reads the cache and then the queue, nothing is sent: a new
  // change would overtake the stored ones (SYNC-G-401), and a refused one is
  // undone in what is read. Only then, as a tab that is signed out can still
  // be the one that sends for the others.
  type Start = { askedToSend: boolean; sessionChangedSince: () => boolean }
  let start: Start | null = null

  function beginStart(): Start {
    holdOutcomes()
    start = {
      askedToSend: false,
      sessionChangedSince: watchForSessionChange(),
    }
    return start
  }

  function currentStart(): Start | null {
    if (start && !start.sessionChangedSince()) {
      return start
    } else {
      return null
    }
  }

  async function initialize(): Promise<void> {
    const current = currentStart() ?? beginStart()
    try {
      await showThenApply(outcomesHeldNow() ?? holdOutcomes(), showStored)
    } catch (error) {
      // The app still has to connect, to show what others change. What is
      // stored goes before any new change.
      console.error('Could not read the queue:', error)
      current.askedToSend = true
    } finally {
      endStart(current)
    }
  }

  function endStart(ended: Start): void {
    if (currentStart() === ended) {
      start = null
      if (pendingCount.value > 0 || ended.askedToSend) {
        void processQueue()
      }
    }
  }

  async function untilStarted(): Promise<void> {
    const giveUpAt = Date.now() + START_WAIT_LIMIT_MS
    while (currentStart() && Date.now() < giveUpAt) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
  }

  async function showStored(): Promise<void> {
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
        const commands = await sendableCommands(stored, sessionChangedSince)
        if (!sessionChangedSince()) showSendable(commands)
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

  function showSendable(commands: StoredCommand[]): void {
    pendingCount.value = commands.length
    for (const command of commands) {
      heldUntil.set(command.id, command.notBefore ?? 0)
    }

    // Loading the cache showed what the queue had then. An overlay whose
    // command another tab has settled since would never end.
    useObjectPoolStore().retainPending(pendingIdsOf(commands))
    useObjectPoolStore().retainHidden(
      new Set(
        commands.flatMap((command) => idsOf(removedBy(command.optimistic)))
      )
    )
    for (const command of commands) {
      showOptimistic(command)
    }
    // Listed before the drain that follows ends (SYNC-G-508)
    showPending(commands)
  }

  // For a workspace about to load from the cache, which doesn't say which of
  // its changes wait to be sent
  async function showWaiting(workspaceId: string): Promise<void> {
    if (outcomesHeldNow()) {
      await showStoredIn(workspaceId)
    } else {
      await showThenApply(holdOutcomes(), () => showStoredIn(workspaceId))
    }
  }

  async function showStoredIn(workspaceId: string): Promise<void> {
    const startedIn = session
    const commands = await getPendingCommandsIn(workspaceId)
    // Not when the user lost the workspace meanwhile
    const isOpen = useWebSocketStore().follows(Scope.workspace(workspaceId))
    if (startedIn === session && isOpen) {
      for (const command of commands) {
        if (!hasOutcome(command)) {
          showOptimistic(command)
        }
      }
    }
  }

  // A command can still be stored after its outcome is known: it is about to
  // be removed, or its answer was lost and a sync message told instead
  function hasOutcome(command: StoredCommand): boolean {
    const state = mutationState(command.id)
    const awaiting = [...awaitingConfirmation.values()]
    if (state === 'confirmed' || state === 'rejected') {
      return true
    } else if (awaiting.some(({ commandId }) => commandId === command.id)) {
      return true
    } else if (command.workspaceId && command.mutationId) {
      const scope = Scope.workspace(command.workspaceId)
      return alreadyConfirmed(scope, command.mutationId)
    } else {
      return false
    }
  }

  // Commands an older protocol queued are reported instead of sent: they
  // carry no mutation numbers, so the server couldn't tell whether one
  // already reached it (SYNC-G-807)
  async function sendableCommands(
    stored: StoredCommand[],
    sessionChangedSince: () => boolean
  ): Promise<StoredCommand[]> {
    const tooOld = stored.filter(isTooOld)
    if (tooOld.length > 0) {
      for (const command of tooOld) {
        // Else the next user would find it (SYNC-G-106)
        if (!sessionChangedSince()) {
          await recordRejection(command, new Error(OLDER_VERSION_REASON))
          await removeQueued(command.id)
          undoOptimistic(command.optimistic)
        }
      }
      // The user can have made a change meanwhile
      const storedNow = await getPendingCommands()
      return storedNow.filter((command) => !isTooOld(command))
    } else {
      return stored
    }
  }

  // For operators: how many changes wait, and how long the oldest has
  // (SYNC-G-1101). The tabs share one queue, so one report a minute is enough.
  // Any tab can make it, as the sending tab can be frozen (SYNC-G-1103).
  async function reportBacklog(): Promise<void> {
    const commands = await getPendingCommands()
    if (commands.length > 0 && !backlogReportedLately()) {
      const oldest = Math.min(...commands.map((command) => command.createdAt))
      reportSyncEvent('queue', {
        count: commands.length,
        // Not below 0 when the clock was set back
        ms: Math.max(0, Date.now() - oldest),
      })
      localStorage.setItem(STORAGE_NAMES.backlogReportedKey, String(Date.now()))
    }
  }

  function backlogReportedLately(): boolean {
    const reportedAt = Number(
      localStorage.getItem(STORAGE_NAMES.backlogReportedKey)
    )
    // A clock that was set back would otherwise stop the reports until it
    // catches up
    return Math.abs(Date.now() - reportedAt) < BACKLOG_REPORT_GAP_MS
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
    // onStored runs as soon as the command is stored, before it is sent.
    // workspaceId: the one the change was made in, for a retry made from
    // another.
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
    const command = stamped({
      method,
      path,
      body,
      workspaceId,
      optimistic,
      ...(queueOptions.contested ? { contested: true } : {}),
    })
    let commandId: string
    try {
      commandId = await addCommand(command)
    } catch (error) {
      throw new ChangeNotStoredError(error)
    }
    const queued = { ...command, id: commandId }
    showQueued(queued, queueOptions.onStored)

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
    const othersGoFirst =
      pendingCount.value - heldCount() > 1 || isProcessing.value
    if (othersGoFirst || currentStart()) {
      void processQueue()
      void refreshPending()
      throw new CommandQueuedError()
    }

    inFlightCommandIds.add(commandId)
    // Listed while in flight too, so a contested change shows as not
    // certain until its outcome (SYNC-G-508)
    void refreshPending()
    const sentIn = session

    let mayDrain = true
    try {
      const result = await send<T>(queued, sentIn)
      if (result.kind === 'accepted') {
        void refreshPending()
        tabs.post({ type: 'changed' })
        return result.response
      } else if (result.kind === 'waiting') {
        // A reconnect may have asked for the drain. After any other failure
        // it waits out the backoff (SYNC-G-1108).
        mayDrain = result.connectionLost
        scheduleRetry(result.retryAfterMs)
        void refreshPending()
        throw new CommandQueuedError()
      } else if (result.kind === 'stopped') {
        mayDrain = false
        throw new CommandQueuedError()
      } else if (result.kind === 'refused') {
        await refuse(result.command, result.error)
        throw result.error
      } else {
        throw result.error
      }
    } finally {
      inFlightCommandIds.delete(commandId)
      if (drainAfterInFlight) {
        drainAfterInFlight = false
        if (mayDrain) {
          void processQueue()
        }
      }
    }
  }

  // Sends one command and settles its answer, except that the caller calls
  // refuse() for a refused one. Settles nothing in a session that ended
  // meanwhile (SYNC-G-115).
  async function send<T>(
    command: QueuedCommand,
    sentIn: object
  ): Promise<SendResult<T>> {
    if (isTooOld(command)) {
      const error = new Error(OLDER_VERSION_REASON)
      return { kind: 'refused', command, error }
    }
    setState(command.id, 'sent')
    const options = await optionsOrNone(command)
    if (sentIn !== session) {
      return { kind: 'sessionEnded', error: new CommandQueuedError() }
    } else if (options === undefined) {
      setState(command.id, unsentState(command))
      failedAttempt(command.id)
      return { kind: 'waiting', connectionLost: false }
    } else {
      return request<T>(command, options, sentIn)
    }
  }

  // None when this device's storage fails: the change stays queued
  async function optionsOrNone(
    command: QueuedCommand
  ): Promise<SendOptions | undefined> {
    try {
      return await sendOptionsFor(command)
    } catch (error) {
      console.error('Could not number a queued change:', error)
      return undefined
    }
  }

  async function request<T>(
    command: QueuedCommand,
    options: SendOptions,
    sentIn: object
  ): Promise<SendResult<T>> {
    let response: ApiResponse<T>
    try {
      response = await executeRequest<T>(
        command.method,
        command.path,
        command.body,
        options,
        command.workspaceId,
        overtakenFor(options)
      )
    } catch (e) {
      return failedSend(command, options, e, sentIn)
    }
    if (sentIn === session) {
      settled(options)
      // Stryker disable next-line CallExpression: failures are read only for rows still queued
      forgetFailures(command.id)
      await accepted(command, response, options)
    }
    if (sentIn === session) {
      retryDelayMs = BASE_RETRY_DELAY_MS
    }
    return { kind: 'accepted', response }
  }

  async function failedSend(
    command: QueuedCommand,
    options: SendOptions,
    error: unknown,
    sentIn: object
  ): Promise<Exclude<SendResult<never>, { kind: 'accepted' }>> {
    if (sentIn !== session) {
      return { kind: 'sessionEnded', error }
    } else if (isRetryableError(error)) {
      // Still offline, or the backend is mid-deploy
      checkWhoseSession(error)
      failedAttempt(command.id)
      return {
        kind: 'waiting',
        connectionLost: isNetworkError(error),
        retryAfterMs: retryAfterMsOf(error),
      }
    } else if (isAuthError(error)) {
      if (await sessionEndedAfter401()) {
        return { kind: 'stopped' }
      } else {
        return { kind: 'waiting', connectionLost: false }
      }
    } else if (isUpdateRequiredError(error)) {
      return { kind: 'stopped' }
    } else {
      const retryAfterMs = await delayAfterServerError(command, error)
      if (sentIn !== session) {
        return { kind: 'sessionEnded', error }
      } else if (retryAfterMs === undefined) {
        settled(options)
        const { mutationId } = options.syncMutation
        return { kind: 'refused', command: { ...command, mutationId }, error }
      } else {
        failedAttempt(command.id)
        return { kind: 'waiting', connectionLost: false, retryAfterMs }
      }
    }
  }

  // The server won't have this change, however often it is sent
  async function refuse(command: QueuedCommand, error: unknown): Promise<void> {
    // Stryker disable next-line CallExpression: failures are read only for rows still queued
    forgetFailures(command.id)
    setState(command.id, 'rejected')
    announceRejected(command.optimistic)
    // First, as it names an object that undoing takes away
    await recordRejection(command, error)
    undoOptimistic(command.optimistic)
    await removeAnswered(command.id)
    tabs.post({ type: 'changed' })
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
    markCreatesSent(command.optimistic, numbers.mutationId)
    const options: SendOptions = {
      syncMutation: {
        ...numbers,
        ackedMutationId: lastOutcomeMutationId,
        userId: command.issuerUserId ?? storageOwner() ?? undefined,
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
    isLastChance = true
    try {
      await untilStarted()
      await untilIdle()
      await processQueue({ includeHeld: true })
      await untilIdle()
    } finally {
      isLastChance = false
    }
  }

  async function untilIdle(): Promise<void> {
    while (isProcessing.value || inFlightCommandIds.size > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
  }

  async function processQueue(
    options: { includeHeld?: boolean } = {}
  ): Promise<void> {
    const starting = currentStart()
    if (!tabs.isSender()) {
      tabs.post({ type: 'enqueued' })
    } else if (starting) {
      starting.askedToSend = true
    } else if (isProcessing.value) {
      retryRequested.value = true
    } else if (inFlightCommandIds.size > 0) {
      drainAfterInFlight = true
    } else {
      await drain(options)
    }
  }

  async function drain(options: { includeHeld?: boolean }): Promise<void> {
    isProcessing.value = true
    const drainedIn = session

    // Human labels of rolled-back optimistic changes plus a count of failed
    // commands that had no rollback linkage, accumulated across the whole
    // drain so the user gets one honest toast, not one per failure.
    const failedRollbacks: (string | null)[] = []
    let unlinkedFailures = 0
    // After a 401 the session is being torn down, and after a 426 the app is
    // about to reload into the new version: until then a retry would only
    // get the same answer.
    let stopped = false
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
        const owner = storageOwner()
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
          // A reset started another session: the rest isn't its to send
          if (drainedIn !== session) break
          const result = await send(command, drainedIn)
          if (drainedIn !== session || result.kind === 'sessionEnded') break
          if (result.kind === 'accepted') {
            advanceProgress()
            sent++
          } else if (result.kind === 'waiting') {
            sawRetryableFailure = true
            retryAfterMs = result.retryAfterMs
            break
          } else if (result.kind === 'stopped') {
            stopped = true
            break
          } else {
            advanceProgress()
            // Counted per command, for the combined toast below: one change
            // of the user's, however many objects it touched
            const refs = optimisticRefs(command.optimistic)
            if (refs.length > 0) {
              failedRollbacks.push(labelForRefs(refs))
            } else {
              unlinkedFailures++
            }
            await refuse(result.command, result.error)
          }
        }
      } while (
        retryRequested.value &&
        drainedIn === session &&
        // A pass asked for meanwhile waits out the backoff (SYNC-G-1108)
        !sawRetryableFailure &&
        !stopped
      )
    } catch (error) {
      console.error('Could not send the queue:', error)
      sawRetryableFailure = true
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
      let counted = false
      try {
        await resyncPendingCount()
        counted = true
        await refreshPending()
      } catch (error) {
        console.error('Could not read the queue:', error)
      }
      tabs.post({ type: 'changed' })
      if (counted && pendingCount.value === 0) {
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
    start = null
    heldOutcomes = null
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
    beginStart,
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
    showWaiting,
    reset,
    $reset,
  }
})

// The queue is the browser's, so another tab may have signed the user this
// page shows out, or someone else in. A change of theirs would then be sent
// as someone else's, or never. accountWatch.ts starts the page again.
function issuer(): string | null {
  const owner = storageOwner()
  const shownUserId = useAuthStore().currentUserId
  if (shownUserId && owner !== shownUserId) {
    throw new Error('Someone signed in or out in another tab')
  } else {
    return owner
  }
}

// Commands queued by an older protocol than this are reported, not sent
const OLDEST_SENDABLE_PROTOCOL_VERSION = 3

function isTooOld(command: Pick<StoredCommand, 'protocolVersion'>): boolean {
  return (command.protocolVersion ?? 0) < OLDEST_SENDABLE_PROTOCOL_VERSION
}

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

// The server has the change by now, so failing to handle its answer must not
// undo the change or send it again. The sync message brings the same state.
function handleAnswer(step: string, handle: () => void): void {
  try {
    handle()
  } catch (error) {
    console.error('Could not handle the answer to a change:', error)
    reportSyncEvent('apply_failure', { messageType: step })
  }
}

async function executeRequest<T>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  opts: MutationOptions,
  workspaceId: string | null | undefined,
  overtaken: (scope: Scope) => boolean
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
    handleAnswer('answer', () =>
      processPoolResponse(response.data, scope, overtaken)
    )
  }
  return response
}
