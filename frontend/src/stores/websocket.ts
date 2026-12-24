import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { checkForServiceWorkerUpdate } from '@/api/swUpdate'
import { handleUpdateRequired, updateRequired } from '@/api/updateRequired'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { useObjectPoolStore } from './objectPool'
import { useWorkspaceStore } from './workspace'
import { useNotificationsStore } from './notifications'
import { Scope } from '@/api/scope'
import { loadCachedScope } from '@/api/cachedScope'
import { emitCursorDropped, emitSyncApplied } from '@/api/syncEvents'
import { restartPage } from '@/api/restartPage'
import { statusOf } from '@/api/networkError'
import { storageOwner } from '@/api/storageOwner'
import { checksumOf } from '@/api/checksum'
import { reportSyncEvent, flushSyncReports } from '@/api/syncReporter'
import type { PoolMember, PoolObject } from '@/types/pool'
import type { DeletedObject } from '@/types/poolUpdate'

type ConnectionState = 'disconnected' | 'connecting' | 'authenticated'

// Protocol 3: the answer to a pull or a poke, for one scope
// (doc/sync/protocol-redesign.md, section 2). Cursors are opaque.
interface PullMessage {
  type: 'sync'
  scope: string
  from: string | null
  to: string | null
  reset: boolean
  syncedAt: string
  objects: PoolObject[]
  deleted: DeletedObject[]
  // This client's mutations the message includes (their confirmation)
  confirmedMutations?: number[]
  // On a reset and its last part: it includes every mutation of this client
  // up to this one
  confirmedUpTo?: number
  // Of the scope's state at `to`, when the pull asked for it
  checksum?: string
  // Object id => the user whose change it carries (SYNC-G-1004)
  changedBy?: Record<string, string>
  // false on the first part of a first load (SYNC-G-204), which carries
  // no cursor; completeTypes then lists the collections it completes
  complete?: boolean
  completeTypes?: string[] | null
  // The event whose every collection the first part carries (SYNC-G-205)
  completeEventId?: string | null
  // On the message completing the answer to a pull that named itself
  requestId?: string
}

interface AuthenticatedMessage {
  type: 'authenticated'
  userId: string
  workspaceIds: string[]
  initialWorkspaceId?: string
}

// The server refuses a scope the user may not follow
interface SyncErrorMessage {
  type: 'sync_error'
  scope?: string
}

interface PongMessage {
  type: 'pong'
  gitSha?: string
}

// A workspace on its way from the cache into the pool
interface CacheLoad {
  holdsPulls: boolean
  // What the server sent is newer, or the user left: nothing more goes in
  overtaken: boolean
  // What the cache holds can still be shown, but not brought up to date
  needsWhole: boolean
  // Of the pulls it holds: whether one asked for a checksum, and their names
  verify: boolean
  requestIds: string[]
}

type ServerMessage =
  | AuthenticatedMessage
  | PullMessage
  | SyncErrorMessage
  | PongMessage
  | { type: 'session_revoked' }
  | { type: 'update_required' }
  | { type: 'error'; message?: string }

export interface ConnectionEvent {
  at: number
  event: 'connecting' | 'connected' | 'disconnected' | 'stalled'
  cause: string
}

const CONNECTION_HISTORY_LIMIT = 50

// Stryker disable next-line StringLiteral: the id only names the store in devtools
export const useWebSocketStore = defineStore('websocket', () => {
  const state = ref<ConnectionState>('disconnected')
  const hasSynced = ref(false)
  // Server changes this client couldn't apply (SYNC-G-317), for
  // diagnostics; while any remain, local state may be out of date
  const syncProblems = ref<
    { scope: string; objectType: string; id: string; error: string }[]
  >([])
  const possiblyStale = computed(() => syncProblems.value.length > 0)
  // Scopes that have arrived whole on this connection (SYNC-G-1005)
  const caughtUpScopes = ref<Scope[]>([])
  // Who last changed each object, and when this client learned of it
  // (SYNC-G-1004); per device, not persisted
  const changedBy = ref<Record<string, { userId: string; at: number }>>({})
  const hasCachedData = ref(false)
  // Recent connection events with their causes, for diagnostics
  // (SYNC-G-806); the most recent CONNECTION_HISTORY_LIMIT, not persisted
  const connectionHistory = ref<ConnectionEvent[]>([])
  // Overwrite reports (SYNC-G-504) received, for diagnostics
  const overwrites = ref(0)

  function recordConnection(
    event: ConnectionEvent['event'],
    cause: string
  ): void {
    connectionHistory.value = [
      ...connectionHistory.value,
      { at: Date.now(), event, cause },
    ].slice(-CONNECTION_HISTORY_LIMIT)
  }
  // Set to true when ticket fetch fails so the loading screen exits and the
  // connection badge becomes visible even before a first successful sync.
  const connectionFailed = ref(false)

  // When each workspace last synced, to say how old its data is
  const syncTimestamps = new Map<string, string>()

  // Per server scope ("user:<id>", "workspace:<id>"): the cursor of the
  // last message applied. Only the server reads it (SYNC-G-318).
  const cursors = new Map<string, string>()
  const userId = ref<string | null>(null)
  // Whose page this was when it connected
  let connectingAs: string | null = null
  // How long another tab's sign-in gets before this page looks into it
  const SIGN_IN_LIMIT_MS = 30_000
  // Since when the server has said the session is another user's
  let anothersSince: number | null = null
  // When a sync message last arrived, for the lost-poke check below
  let lastSyncMessageAt = 0

  // The command queue's client, named in pulls so messages can list which
  // of its mutations they include
  let clientId: string | null = null

  // Divergence check (SYNC-G-313): a checksum costs the server a full read
  // of the scope, so the workspace is verified at most this often
  const VERIFY_INTERVAL_MS = 6 * 60 * 60 * 1000
  let lastVerifyAt = 0

  // Workspace scopes pulled on this connection, which the server follows
  // until told otherwise
  const pulledWorkspaceScopes = new Set<string>()

  // Whether memory holds something of the scope, if only the first part. A
  // start that is still reading the cache asks this before it adds a scope:
  // then the server was first, and what the cache holds is older.
  function hasArrived(scope: Scope): boolean {
    const serverScope = serverScopeOf(scope)
    return (
      serverScope !== null &&
      (loadedScopes.value.includes(serverScope) ||
        serverScope in incomplete.value)
    )
  }

  // Workspaces loading from the cache, by server scope
  const cacheLoads = new Map<string, CacheLoad>()
  // A stuck IndexedDB must not keep a workspace from loading: after this
  // long it comes from the server, whole
  const CACHE_LOAD_LIMIT_MS = 5_000

  // Shows a workspace from the cache, then pulls what changed since. The
  // cursor belongs to the objects in memory, so it comes from the cache with
  // them, and pulls wait for it: an answer that came before the objects
  // could not remove those deleted meanwhile (SYNC-G-303).
  async function loadThenPull(workspaceId: string): Promise<void> {
    const serverScope = `workspace:${workspaceId}`
    const load: CacheLoad = {
      holdsPulls: true,
      overtaken: false,
      needsWhole: false,
      verify: false,
      requestIds: [],
    }
    cacheLoads.set(serverScope, load)
    let limit: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      loadWorkspaceFromCache(workspaceId, load),
      new Promise<void>((resolve) => {
        limit = setTimeout(resolve, CACHE_LOAD_LIMIT_MS)
      }),
    ])
    clearTimeout(limit)
    // Not when the user left it meanwhile, or left it and came back
    if (cacheLoads.get(serverScope) === load) {
      load.holdsPulls = false
      pull(serverScope, load.verify)
      for (const requestId of load.requestIds) {
        pull(serverScope, false, requestId)
      }
    }
  }

  async function loadWorkspaceFromCache(
    workspaceId: string,
    load: CacheLoad
  ): Promise<void> {
    const pool = useObjectPoolStore()
    const scope = Scope.workspace(workspaceId)
    const mine = ownMembership(workspaceId)
    // Before the cache, so the values from before a change don't show for a
    // moment
    await showWaitingChanges(workspaceId)
    let hasCurrentRole = mine === undefined
    const stored = await loadCachedScope(
      scope,
      () => load.overtaken,
      (objects) => {
        hasCurrentRole ||= objects.some(
          (object) =>
            object.id === mine!.id && (object as PoolMember).role === mine!.role
        )
        pool.importObjects(objects, { scope, fromCache: true })
      }
    )
    if (stored) {
      if (stored.syncedAt) {
        restoreSyncTimestamp(workspaceId, stored.syncedAt)
      }
      if (stored.cursor) {
        const { serverScope, cursor } = stored.cursor
        // Cached permissions are those of the role the user had then. When
        // that changed, the workspace is needed whole (SYNC-G-702).
        if (hasCurrentRole && !load.needsWhole) {
          restoreCursor(serverScope, cursor)
        } else {
          restoreCursor(serverScope, null)
        }
      }
    }
  }

  // The workspace opens without them when the queue can't be loaded or read
  async function showWaitingChanges(workspaceId: string): Promise<void> {
    try {
      const { useCommandQueueStore } = await import('./commandQueue')
      await useCommandQueueStore().showWaiting(workspaceId)
    } catch (error) {
      console.error('Could not show the waiting changes:', error)
    }
  }

  // The user's own membership, as the personal scope has it: that one is
  // always followed, so it is current
  function ownMembership(workspaceId: string): PoolMember | undefined {
    const me = userId.value ?? connectingAs
    return useObjectPoolStore()
      .getAll('member')
      .find((m) => m.userId === me && m.workspaceId === workspaceId)
  }

  // Ends a scope's load from the cache: the server's state is newer
  function overtakeCacheLoad(serverScope: string): void {
    const load = cacheLoads.get(serverScope)
    if (load) {
      load.overtaken = true
    }
  }

  // The workspace is no longer in memory, and neither is what was known of
  // the copy that was
  function leaveScope(serverScope: string): void {
    const load = cacheLoads.get(serverScope)
    if (load) {
      load.overtaken = true
      cacheLoads.delete(serverScope)
      load.requestIds.forEach(caughtUpWith)
    }
    cursors.delete(serverScope)
    loadedScopes.value = loadedScopes.value.filter((s) => s !== serverScope)
    const scope = Scope.fromServer(serverScope)
    caughtUpScopes.value = caughtUpScopes.value.filter((s) => s !== scope)
    forgetIncomplete(serverScope)
  }

  function forgetIncomplete(serverScope: string): void {
    const rest = { ...incomplete.value }
    delete rest[serverScope]
    incomplete.value = rest
  }

  function pull(scope: string, verify = false, requestId?: string): void {
    const load = cacheLoads.get(scope)
    if (load?.holdsPulls) {
      load.verify ||= verify
      if (requestId) load.requestIds.push(requestId)
    } else {
      sendPull(scope, verify, requestId)
    }
  }

  function sendPull(scope: string, verify: boolean, requestId?: string): void {
    if (scope.startsWith('workspace:')) pulledWorkspaceScopes.add(scope)
    const message: Record<string, unknown> = {
      type: 'pull',
      scope,
      cursor: cursors.get(scope) ?? null,
    }
    if (clientId) message.clientId = clientId
    if (verify) message.verify = true
    // Stryker disable next-line ConditionalExpression: JSON leaves out an undefined requestId
    if (requestId) message.requestId = requestId
    if (!cursors.has(scope) && holdsNothingFor(scope)) {
      message.firstLoad = true
      // What the user opened comes first (SYNC-S-016)
      const focus = deepLinkedEventId()
      if (focus && scope.startsWith('workspace:')) message.focusEventId = focus
    }
    send(message)
  }

  // Pulls waiting for their answer to apply, by the name they gave
  const catchingUp = new Map<string, () => void>()

  // Resolves once this client has caught up with the server as it was
  // when asked, for example before saying a deep link's object doesn't
  // exist (SYNC-G-1009). Without a connection there is nothing to wait for.
  function catchUp(scope: string): Promise<void> {
    if (state.value !== 'authenticated') return Promise.resolve()
    return new Promise((resolve) => {
      const requestId = crypto.randomUUID()
      catchingUp.set(requestId, resolve)
      pull(scope, false, requestId)
    })
  }

  function caughtUpWith(requestId: string): void {
    catchingUp.get(requestId)?.()
    // Stryker disable next-line CallExpression: resolving a promise again does nothing
    catchingUp.delete(requestId)
  }

  function deepLinkedEventId(): string | null {
    const match = /^\/events\/([0-9a-f-]{36})(\/|$)/.exec(
      window.location.pathname
    )
    return match ? match[1]! : null
  }

  function holdsNothingFor(serverScope: string): boolean {
    const scope = Scope.fromServer(serverScope) ?? Scope.personal()
    return useObjectPoolStore().serverObjectsIn(scope).length === 0
  }

  // Scopes whose first load is still arriving, with the collections that
  // already have (SYNC-G-206) and the event that has whole (SYNC-G-205)
  const incomplete = ref<
    Record<string, { types: string[]; eventId: string | null }>
  >({})

  // Scopes that have arrived whole at least once, from the server or the
  // cache
  // Stryker disable next-line ArrayDeclaration: no scope has that name
  const loadedScopes = ref<string[]>([])

  function markLoaded(serverScope: string): void {
    // Stryker disable next-line ConditionalExpression: a repeat entry changes nothing
    if (!loadedScopes.value.includes(serverScope)) {
      loadedScopes.value = [...loadedScopes.value, serverScope]
    }
  }

  function markCaughtUp(serverScope: string): void {
    const scope = Scope.fromServer(serverScope)
    if (scope && !caughtUpScopes.value.includes(scope)) {
      caughtUpScopes.value = [...caughtUpScopes.value, scope]
    }
  }

  function isComplete(serverScope: string, objectType?: string): boolean {
    const arrived = incomplete.value[serverScope]
    if (arrived) {
      return arrived.types.some((type) => type === objectType)
    } else {
      return loadedScopes.value.includes(serverScope)
    }
  }

  // Whether every collection of one event has arrived: with the whole
  // scope, or with a first part that put that event first
  function isEventComplete(serverScope: string, eventId: string): boolean {
    const arrived = incomplete.value[serverScope]
    if (arrived) {
      return arrived.eventId === eventId
    } else {
      return loadedScopes.value.includes(serverScope)
    }
  }

  // Compares the server's checksum with this client's copy of the scope,
  // and resets the scope when they differ. Skipped while local work is
  // unconfirmed, since local state then differs on purpose.
  async function verifyChecksum(
    serverScope: string,
    scope: Scope,
    checksum: string
  ): Promise<void> {
    const pool = useObjectPoolStore()
    if (pool.hasUnconfirmedWork()) return
    const local = await checksumOf(verifiedObjectsIn(scope))
    if (local !== checksum) {
      // Stryker disable next-line CallExpression: logging only
      console.warn(
        // Stryker disable next-line StringLiteral: log text
        `[WebSocket] ${serverScope} differs from the server; resetting it`
      )
      reportSyncEvent('divergence', { scopeKind: serverScope.split(':')[0]! })
      dropCursor(serverScope)
      // The user may have left the workspace meanwhile
      if (follows(serverScope)) pull(serverScope)
    }
  }

  // The scope's objects as the server's checksum covers them, which leaves
  // notifications out: only the personal scope holds them, and the pool
  // keeps older ones the inbox loaded, beyond the window a sync message
  // holds (SYNC-G-313)
  function verifiedObjectsIn(scope: Scope): PoolObject[] {
    return useObjectPoolStore()
      .serverObjectsIn(scope)
      .filter((object) => object.objectType !== 'notification')
  }

  function getClientId(): string | null {
    return clientId
  }

  function setClientId(id: string): void {
    if (id !== clientId) {
      clientId = id
      // Tell the server now, before the first mutation's changes arrive
      if (state.value === 'authenticated') pullFollowedScopes()
    }
  }

  function follows(scope: string): boolean {
    return followedScopes().includes(scope)
  }

  function followedScopes(): string[] {
    const scopes: string[] = []
    if (userId.value) scopes.push(`user:${userId.value}`)
    const wsId = useWorkspaceStore().currentWorkspaceId
    if (wsId) scopes.push(`workspace:${wsId}`)
    return scopes
  }

  // Repair (SYNC-G-804): forget every cursor, so each followed scope comes
  // back whole and replaces the local copy
  function rebuildFromServer(): void {
    followedScopes().forEach(dropCursor)
    // Caught up again once each rebuild has arrived whole (SYNC-G-801)
    // Stryker disable next-line ArrayDeclaration: no scope has that name
    caughtUpScopes.value = []
    pullFollowedScopes()
  }

  // Checks the current workspace against the server now
  function verifyWorkspace(): void {
    const wsId = useWorkspaceStore().currentWorkspaceId
    if (wsId) pull(`workspace:${wsId}`, true)
  }

  function pullFollowedScopes(): void {
    const verify = Date.now() - lastVerifyAt >= VERIFY_INTERVAL_MS
    if (verify) lastVerifyAt = Date.now()
    for (const scope of followedScopes()) {
      pull(scope, verify)
    }
  }

  // The server scope behind a pool scope, or null for the personal scope
  // before the user is known.
  function serverScopeOf(poolScope: Scope): string | null {
    const wsId = Scope.workspaceId(poolScope)
    if (wsId) return `workspace:${wsId}`
    if (userId.value) return `user:${userId.value}`
    return null
  }

  function cursorEntries(): [string, string][] {
    return [...cursors.entries()]
  }

  function getCursor(scope: string): string | undefined {
    return cursors.get(scope)
  }

  // So the next pull brings the scope whole, also when the user leaves the
  // workspace or the app before its answer
  function dropCursor(serverScope: string): void {
    const load = cacheLoads.get(serverScope)
    if (load) {
      load.needsWhole = true
    }
    cursors.delete(serverScope)
    emitCursorDropped(serverScope)
  }

  // With the cached data it describes; null when that has to load again
  function restoreCursor(scope: string, cursor: string | null): void {
    markLoaded(scope)
    if (cursor !== null) {
      cursors.set(scope, cursor)
    }
  }

  let socket: WebSocket | null = null
  let reconnectTimeout: ReturnType<typeof setTimeout> | undefined
  let pingInterval: ReturnType<typeof setInterval> | undefined
  // Armed after each ping; cleared on the corresponding pong. If it fires,
  // the connection is half-open (server dead, TCP RST lost, mobile tower
  // handoff, etc.) and we force a reconnect.
  //
  // The watchdog must stay strictly shorter than the ping interval:
  // sendPingWithWatchdog re-arms the watchdog on every ping, so an interval
  // at or below the watchdog would keep deferring detection forever. The
  // interval only runs while the tab is visible (background JS is frozen or
  // throttled on mobile) and must stay well under the server's 90s idle
  // prune — 10s leaves one dropped ping of slack. Worst-case detection of a
  // silently dead socket is interval + watchdog = 15s.
  let pongTimeout: ReturnType<typeof setTimeout> | undefined
  const PING_INTERVAL_MS = 10_000
  const PONG_TIMEOUT_MS = 5_000
  // Armed when the socket is created; cleared once the server has
  // authenticated it. The ping watchdog only starts then, so this covers a
  // handshake or authentication that never completes.
  let authenticationTimeout: ReturnType<typeof setTimeout> | undefined
  const AUTHENTICATION_TIMEOUT_MS = 15_000
  let reconnectAttempts = 0
  let timesStopped = 0
  const MIN_RECONNECT_DELAY_MS = 500
  const gitSha = ref<string | null>(null)
  // When the server was last heard from, and how long the last ping took
  // to be answered: measured reachability (SYNC-G-1002)
  const lastContactAt = ref<number | null>(null)
  const roundTripMs = ref<number | null>(null)
  let pingSentAt: number | null = null

  function getSyncedAt(workspaceId: string): string | undefined {
    return syncTimestamps.get(workspaceId)
  }

  function restoreSyncTimestamp(workspaceId: string, syncedAt: string): void {
    syncTimestamps.set(workspaceId, syncedAt)
  }

  async function getWebSocketUrl(): Promise<string> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)
    let data: { ticket: string }
    try {
      const result = await rawApi.post<{ ticket: string }>(
        '/auth/ws-ticket',
        undefined,
        { silent: true, signal: controller.signal }
      )
      data = result.data
    } finally {
      clearTimeout(timeout)
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = window.location.host
    // `v` advertises the protocol version; a server that no longer supports
    // it answers with an update_required message instead of syncing.
    const url = `${protocol}//${host}/ws?ticket=${encodeURIComponent(data.ticket)}&v=${PROTOCOL_VERSION}`

    // Protocol 3: nothing to sync on the URL. The scopes are pulled from
    // their cursors once authenticated.
    return url
  }

  async function connect(): Promise<void> {
    const timesStoppedAtStart = timesStopped
    const wasStopped = () => timesStopped !== timesStoppedAtStart

    // Don't connect if not authenticated (cookie-based, no token to check)
    const { useAuthStore } = await import('./auth')
    const authStore = useAuthStore()
    if (!authStore.isAuthenticated) return

    // If stopped meanwhile, or already connecting or connected, skip. Also
    // when outdated: the server refuses this version until the page reloads.
    if (
      wasStopped() ||
      updateRequired.value ||
      state.value !== 'disconnected'
    ) {
      return
    }

    // A socket that reported an error without closing is still around
    cleanup()
    connectingAs = authStore.currentUserId
    state.value = 'connecting'
    recordConnection('connecting', 'connect')
    connectionFailed.value = false

    // Register online + visibility listeners for this connection attempt.
    // removeEventListener before adding ensures idempotency across reconnect cycles.
    window.removeEventListener('online', onOnline)
    window.addEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
    window.addEventListener('offline', onOffline)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    document.addEventListener('visibilitychange', onVisibilityChange)

    try {
      const url = await getWebSocketUrl()
      if (!wasStopped()) {
        openSocket(url)
      }
    } catch (e) {
      if (!wasStopped()) {
        handleFailedTicket(e)
      }
    }
  }

  function openSocket(url: string): void {
    socket = new WebSocket(url)
    pulledWorkspaceScopes.clear()

    socket.onopen = () => {
      // Strip the ticket from the URL before logging to avoid leaking the JWT
      const safeUrl = url.replace(/ticket=[^&]+/, 'ticket=<redacted>')
      console.info('[WebSocket] Connected to', safeUrl)
    }

    socket.onmessage = (event) => {
      handleMessage(event.data)
    }

    socket.onclose = (event) => {
      console.warn(
        `[WebSocket] Closed — code: ${event.code}, reason: ${event.reason || '(none)'}, reconnect attempt: ${reconnectAttempts + 1}`
      )
      recordConnection('disconnected', `closed ${event.code}`)
      cleanup()
      scheduleReconnect()
    }

    socket.onerror = (event) => {
      console.warn('[WebSocket] Error', event)
      // Reset state so the close handler (or reconnect logic) can proceed.
      // Without this, a socket error without a close event leaves state stuck.
      state.value = 'disconnected'
      recordConnection('disconnected', 'error')
    }

    authenticationTimeout = setTimeout(
      giveUpAuthenticating,
      AUTHENTICATION_TIMEOUT_MS
    )
  }

  // Tries again after the backoff, not at once: a server that accepts
  // sockets but authenticates none would otherwise have every client
  // retrying at a steady pace (SYNC-G-1108)
  function giveUpAuthenticating(): void {
    // Stryker disable next-line CallExpression,StringLiteral: logging only
    console.warn('[WebSocket] Not authenticated in time, trying again')
    recordConnection('stalled', 'not authenticated')
    cleanup()
    scheduleReconnect()
  }

  function handleFailedTicket(e: unknown): void {
    state.value = 'disconnected'
    recordConnection('disconnected', 'no ticket')
    // After a 401 the API client finds out whether the session ended. If so,
    // the reset that follows cancels the reconnect; if not, it is needed.
    if (statusOf(e) !== 401) {
      // Surface the failure: exit the loading screen so the connection badge
      // is visible even when hasSynced and hasCachedData are both false.
      console.warn('[WebSocket] Ticket fetch failed', e)
      connectionFailed.value = true
    }
    scheduleReconnect()
  }

  function handleMessage(raw: string): void {
    lastContactAt.value = Date.now()
    let message: ServerMessage
    try {
      message = JSON.parse(raw) as ServerMessage
    } catch {
      console.warn('[WebSocket] Invalid JSON received')
      return
    }

    try {
      dispatch(message)
    } catch (error) {
      // A bug, not the server's doing: reported, and what it was applying
      // counts as possibly out of date (SYNC-G-1102)
      // Stryker disable next-line StringLiteral,CallExpression: logging only
      console.error('[WebSocket] Failed to handle a message', error)
      reportSyncEvent('unhandled', { messageType: message.type })
      if (message.type === 'sync') {
        syncProblems.value = [
          ...syncProblems.value,
          {
            scope: message.scope,
            objectType: 'message',
            id: '',
            error: String(error),
          },
        ]
      }
    }
  }

  function dispatch(message: ServerMessage): void {
    switch (message.type) {
      case 'authenticated':
        authenticateAs(message)
        break
      case 'sync':
        handlePull(message)
        break
      case 'sync_error':
        handleSyncError(message)
        break
      case 'pong':
        handlePong(message)
        break
      case 'session_revoked':
        void handleSessionRevoked()
        break
      case 'update_required':
        handleUpdateRequiredMessage()
        break
      case 'error':
        console.warn('[WebSocket] Server error:', message.message)
        break
    }
  }

  // For a workspace, a refusal means access was lost
  function handleSyncError(message: SyncErrorMessage): void {
    // Stryker disable next-line CallExpression,StringLiteral: logging only
    console.warn('[WebSocket] Sync refused:', message.scope)
    // Stryker disable next-line StringLiteral: an unknown scope names no workspace
    const scope = Scope.fromServer(message.scope ?? '')
    const id = scope && Scope.workspaceId(scope)
    if (id) {
      const name = useObjectPoolStore().get('workspace', id)?.name
      loseAccess(id, name ?? 'a workspace', false)
    }
  }

  function handlePong(message: PongMessage): void {
    // Server is alive — clear any armed pong timeout before doing anything
    // else, so a slow gitSha handler can't accidentally let the timeout fire.
    clearTimeout(pongTimeout)
    pongTimeout = undefined
    if (pingSentAt !== null) {
      roundTripMs.value = Date.now() - pingSentAt
      pingSentAt = null
    }
    if (!message.gitSha) return
    const previous = gitSha.value
    gitSha.value = message.gitSha
    if (previous !== null && previous !== message.gitSha) {
      // Server reports a different git SHA — there's a fresh deploy. Trigger
      // an immediate service worker update check; the standard onNeedRefresh
      // flow in registerSW.ts schedules the auto-update once the new SW
      // finishes installing.
      void checkForServiceWorkerUpdate()
    }
  }

  function handleUpdateRequiredMessage(): void {
    // Stryker disable next-line CallExpression,StringLiteral: logging only
    console.warn('[WebSocket] Server requires a newer client — updating')
    void handleUpdateRequired()
  }

  async function handleSessionRevoked(): Promise<void> {
    // Stryker disable next-line CallExpression,StringLiteral: logging only
    console.warn('[WebSocket] Session revoked by another device')
    const { handleSessionExpired } = await import('@/api/sessionExpired')
    await handleSessionExpired()
  }

  // Tabs share one session, so it is another user's once they signed in from
  // another tab. Their data may not mix with what this page holds. Until that
  // sign-in has prepared the storage the tabs share, only try again later: it
  // may be going on in this very page. One that takes too long won't finish.
  function authenticateAs(message: AuthenticatedMessage): void {
    if (connectingAs === null || connectingAs === message.userId) {
      handleAuthenticated(message)
    } else if (storageOwner() === message.userId) {
      disconnect()
      void restartPage()
    } else {
      cleanup()
      scheduleReconnect()
      anothersSince ??= Date.now()
      if (Date.now() - anothersSince >= SIGN_IN_LIMIT_MS) {
        void checkSession()
      }
    }
  }

  async function checkSession(): Promise<void> {
    const { useAuthStore } = await import('./auth')
    useAuthStore().checkSession()
  }

  function handleAuthenticated(message: AuthenticatedMessage): void {
    anothersSince = null
    clearTimeout(authenticationTimeout)
    state.value = 'authenticated'
    recordConnection('connected', 'authenticated')
    reconnectAttempts = 0
    caughtUpScopes.value = []
    gitSha.value = null

    // No workspaces → no workspace sync will ever arrive; the personal
    // sync is all there is, so don't hold the loading screen for more.
    if (message.workspaceIds.length === 0) {
      hasSynced.value = true
    }

    // Initialize workspace selection, then bring every followed scope up
    // to date from its cursor; the server then pokes as they change.
    const workspaces = useWorkspaceStore()
    const before = workspaces.currentWorkspaceId
    workspaces.initialize(message.workspaceIds)
    const after = workspaces.currentWorkspaceId
    userId.value = message.userId
    if (before !== after) {
      if (after === null) {
        leaveOtherWorkspaces(null)
      } else if (before === null) {
        // A start, which has loaded the cache already
        hasSynced.value = false
      } else {
        openWorkspace(after)
      }
    }
    lastSyncMessageAt = Date.now()
    lastReportFlushAt = Date.now()
    if (lastVerifyAt === 0) lastVerifyAt = Date.now()
    pullFollowedScopes()

    // Start ping interval to keep connection alive. Arm a pong timeout on
    // each ping so we detect half-open connections where the server is dead
    // but the browser still thinks the socket is OPEN. The tick doubles as
    // the reconciliation check for always-visible clients (pinned tabs,
    // kiosks) that never hit the connect/switch/visibility request points.
    pingInterval = setInterval(() => {
      sendPingWithWatchdog()
      pullIfQuiet()
      flushReportsIfDue()
    }, PING_INTERVAL_MS)

    // Process any queued commands on reconnect
    void import('./commandQueue').then(({ useCommandQueueStore }) => {
      const commandQueue = useCommandQueueStore()
      void commandQueue.processQueue()
    })
  }

  // Applies a protocol 3 message only if it follows on from the cursor
  // this client holds (SYNC-G-312): anything else was overtaken or missed
  // one, so pull again from the cursor. A reset replaces the scope.
  function handlePull(message: PullMessage): void {
    lastSyncMessageAt = Date.now()
    // On its way when the user left that workspace
    if (message.scope.startsWith('workspace:') && !follows(message.scope)) {
      if (message.requestId) {
        caughtUpWith(message.requestId)
      }
      return
    }
    const held = cursors.get(message.scope) ?? null
    // The second part of a first load follows on from its first, and from
    // no cursor; without that first part, half the scope would be missing
    const isLostPart =
      message.from === null && !(message.scope in incomplete.value)
    if (!message.reset && (message.from !== held || isLostPart)) {
      pull(message.scope, false, message.requestId)
      return
    }

    overtakeCacheLoad(message.scope)
    const scope = Scope.fromServer(message.scope) ?? Scope.personal()
    const wsId = Scope.workspaceId(scope)

    // Advance before applying, since persistence reads the cursor when the
    // replace fires. The first part of a first load has no cursor yet, and
    // replaces whatever the one held described, so its second part (from
    // no cursor) follows on from it.
    if (message.to !== null) {
      cursors.set(message.scope, message.to)
    } else if (message.reset) {
      cursors.delete(message.scope)
    }
    if (message.complete === false) {
      incomplete.value = {
        ...incomplete.value,
        [message.scope]: {
          // Stryker disable next-line ArrayDeclaration: no collection has that name
          types: message.completeTypes ?? [],
          eventId: message.completeEventId ?? null,
        },
      }
    } else {
      markLoaded(message.scope)
      markCaughtUp(message.scope)
      forgetIncomplete(message.scope)
    }
    // Stryker disable next-line ConditionalExpression: timestamps are only read by workspace id
    if (wsId) {
      useWorkspaceStore().markRegained(wsId)
      syncTimestamps.set(wsId, message.syncedAt)
    }

    // The user's own data lists only workspaces they're in
    if (!wsId) {
      for (const object of message.objects) {
        if (object.objectType === 'workspace') {
          useWorkspaceStore().markRegained(object.id)
        }
      }
    }

    // Names of workspaces this message takes away, read before it applies
    const lostNames = new Map<string, string>()
    for (const gone of message.deleted) {
      if (!wsId && gone.objectType === 'workspace') {
        const workspace = useObjectPoolStore().get('workspace', gone.id)
        lostNames.set(gone.id, workspace?.name ?? 'a workspace')
      }
    }

    // Read before the message applies, to compare with
    const roleChangedIn = workspacesWithOwnRoleChanged(message.objects)

    // A change this client can't apply doesn't stop the rest (SYNC-G-317):
    // it is recorded, and the scope counts as possibly out of date until a
    // reset of it applies cleanly.
    const pool = useObjectPoolStore()
    if (message.reset) {
      clearProblems(message.scope)
    }
    overwrites.value += message.objects.filter(
      (o) =>
        o.objectType === 'notification' &&
        (o as { kind?: unknown }).kind === 'change_overwritten' &&
        pool.getServer('notification', o.id) === undefined
    ).length
    const known = message.objects.filter((o) => {
      if (pool.isKnownType(o.objectType)) return true
      recordProblem(message.scope, o, 'unknown object type')
      // Stryker disable next-line BooleanLiteral: the pool skips types it doesn't know
      return false
    })
    if (message.reset) {
      applyTolerantly(message.scope, scope, { kind: 'replace', objects: known })
    } else {
      applyTolerantly(message.scope, scope, {
        kind: 'merge',
        objects: known,
        deleted: message.deleted,
      })
    }

    // A whole load, its last part included, says how far it includes this
    // client's mutations
    if (message.complete !== false) {
      pool.forgetProcessedCreates(scope, message.confirmedUpTo ?? 0)
    }
    if (wsId) {
      hasSynced.value = true
    }
    for (const [lostId, name] of lostNames) {
      loseAccess(lostId, name, message.changedBy?.[lostId] === userId.value)
    }
    // Left in no workspace, so no workspace sync is coming to wait for
    if (!wsId && useWorkspaceStore().currentWorkspaceId === null) {
      hasSynced.value = true
    }
    reloadForRoles(message, roleChangedIn)
    if (message.checksum) {
      void verifyChecksum(message.scope, scope, message.checksum)
    }
    if (message.changedBy) {
      const at = Date.now()
      const learned = { ...changedBy.value }
      for (const [id, user] of Object.entries(message.changedBy)) {
        learned[id] = { userId: user, at }
      }
      changedBy.value = learned
    }
    // Stryker disable next-line ConditionalExpression: a message without a requestId finds no waiter
    if (message.requestId) {
      caughtUpWith(message.requestId)
    }
    // A first load confirms once it has all arrived
    if (message.complete !== false) {
      emitSyncApplied({
        scope: message.scope,
        confirmedMutations: message.confirmedMutations ?? [],
        reset: message.reset,
        confirmedUpTo: message.confirmedUpTo,
      })
    }
  }

  // The workspaces where the user's own role changes. A profile edit
  // touches the user's membership rows too, and only the role matters
  // here. A membership this client doesn't hold counts.
  function workspacesWithOwnRoleChanged(objects: PoolObject[]): string[] {
    const pool = useObjectPoolStore()
    // Stryker disable next-line ArrayDeclaration: a scope with no cursor reloads nothing
    const changed: string[] = []
    for (const o of objects) {
      // Stryker disable next-line ConditionalExpression: other types carry no role
      if (o.objectType === 'member') {
        const member = o as PoolMember
        if (
          member.userId === userId.value &&
          pool.get('member', member.id)?.role !== member.role
        ) {
          changed.push(`workspace:${member.workspaceId}`)
        }
      }
    }
    return changed
  }

  // Permissions ride on every object and depend on the user's role in the
  // workspace, so a change to it means reloading the workspace, whichever
  // scope brought the change: the personal scope carries the user's own
  // membership rows too, and may bring it first (SYNC-G-702). A workspace
  // never loaded will load whole anyway.
  function reloadForRoles(message: PullMessage, scopes: string[]): void {
    for (const scope of scopes) {
      const fresh = message.reset && message.scope === scope
      const isKnown = cursors.has(scope) || cacheLoads.has(scope)
      if (isKnown && !fresh) {
        dropCursor(scope)
        if (follows(scope)) pull(scope)
      }
    }
  }

  // The user can no longer see a workspace (SYNC-G-701): its data leaves
  // memory and storage, and the user is told why, including when it was
  // their own change (SYNC-S-028)
  function loseAccess(workspaceId: string, name: string, byMe: boolean): void {
    useObjectPoolStore().forgetScope(Scope.workspace(workspaceId))
    leaveScope(`workspace:${workspaceId}`)
    clearProblems(`workspace:${workspaceId}`)
    syncTimestamps.delete(workspaceId)
    // Leaving the workspace in view also gets its next pull refused
    const workspaces = useWorkspaceStore()
    if (workspaces.markLost(workspaceId)) {
      if (byMe) {
        useNotificationsStore().showInfo(`You left ${name}.`)
      } else {
        useNotificationsStore().showInfo(
          `You no longer have access to ${name}.`
        )
      }
    }
    if (workspaces.currentWorkspaceId === workspaceId) {
      const next = useObjectPoolStore()
        .getAll('workspace')
        .find((w) => workspaces.isYours(w.id))
      if (next) void workspaces.switchWorkspace(next.id)
    }
  }

  // Applies a message in one step; if that throws, object by object, so
  // one bad change can't block the others.
  function applyTolerantly(
    serverScope: string,
    scope: Scope,
    update:
      | { kind: 'replace'; objects: PoolObject[] }
      | { kind: 'merge'; objects: PoolObject[]; deleted: DeletedObject[] }
  ): void {
    const pool = useObjectPoolStore()
    try {
      pool.applyUpdate(scope, update)
    } catch {
      // Stryker disable next-line ConditionalExpression: a reset deletes nothing
      if (update.kind === 'merge') {
        // Stryker disable next-line StringLiteral: the pool merges any update that isn't a replace
        pool.applyUpdate(scope, { kind: 'merge', deleted: update.deleted })
      }
      const applied = update.objects.filter((object) => {
        try {
          pool.applyUpdate(scope, { kind: 'merge', objects: [object] })
          return true
        } catch (e) {
          recordProblem(serverScope, object, String(e))
          return false
        }
      })
      // Replaced with what applied, so an object the reset brings again
      // keeps this client's pending changes to it
      if (update.kind === 'replace') {
        pool.applyUpdate(scope, { kind: 'replace', objects: applied })
      }
    }
  }

  function recordProblem(
    scope: string,
    object: { objectType: string; id: string },
    error: string
  ): void {
    // Stryker disable next-line CallExpression: logging only
    console.warn(
      // Stryker disable next-line StringLiteral: log text
      `[WebSocket] Could not apply ${object.objectType} ${object.id}: ${error}`
    )
    reportSyncEvent('apply_failure', { objectType: object.objectType })
    syncProblems.value = [
      ...syncProblems.value,
      { scope, objectType: object.objectType, id: object.id, error },
    ]
  }

  function clearProblems(scope: string): void {
    syncProblems.value = syncProblems.value.filter((p) => p.scope !== scope)
  }

  // The user moved to a workspace: stops following any other
  function openWorkspace(workspaceId: string): void {
    hasSynced.value = false
    // hasCachedData stays as-is — it gates the full-page loader, not per-
    // route loading. Personal data (workspace selector, own memberships,
    // notifications) is still in the pool, so the layout should keep
    // rendering during the switch; route-level skeletons handle the empty
    // new-workspace view until the sync arrives.
    const next = `workspace:${workspaceId}`
    for (const scope of pulledWorkspaceScopes) {
      if (scope !== next) {
        send({ type: 'unfollow', scope })
        pulledWorkspaceScopes.delete(scope)
      }
    }
    leaveOtherWorkspaces(next)
    if (cacheLoads.has(next) || hasArrived(Scope.workspace(workspaceId))) {
      // Never left, so it is in memory or on its way there
      pull(next)
    } else {
      void loadThenPull(workspaceId)
    }
  }

  function leaveOtherWorkspaces(current: string | null): void {
    const known = new Set([
      ...cacheLoads.keys(),
      ...loadedScopes.value,
      ...Object.keys(incomplete.value),
    ])
    for (const scope of known) {
      if (scope.startsWith('workspace:') && scope !== current) {
        leaveScope(scope)
      }
    }
  }

  function send(data: object): void {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(data))
    }
  }

  function sendPingWithWatchdog(): void {
    pingSentAt = Date.now()
    send({ type: 'ping' })
    clearTimeout(pongTimeout)
    pongTimeout = setTimeout(() => {
      // Stryker disable next-line CallExpression: logging only
      console.warn(
        // Stryker disable next-line StringLiteral: log text
        '[WebSocket] Pong timeout — connection looks half-open, reconnecting'
      )
      pongTimeout = undefined
      recordConnection('stalled', 'no pong')
      reconnect()
    }, PONG_TIMEOUT_MS)
  }

  function stopWatching(): void {
    clearTimeout(authenticationTimeout)
    clearInterval(pingInterval)
    pingInterval = undefined
    clearTimeout(pongTimeout)
    pongTimeout = undefined
  }

  // Also gives up an attempt still waiting for its ticket
  function stopConnecting(): void {
    timesStopped++
    clearTimeout(reconnectTimeout)
    reconnectTimeout = undefined
    reconnectAttempts = 0
  }

  // Without its handlers, which would schedule a reconnect or mark the
  // next attempt as disconnected
  function closeQuietly(): void {
    if (socket) {
      socket.onclose = null
      socket.onerror = null
      socket.close()
      socket = null
    }
  }

  function cleanup(): void {
    stopWatching()
    closeQuietly()
    state.value = 'disconnected'
  }

  function scheduleReconnect(): void {
    const backoff = Math.min(1000 * Math.pow(2, reconnectAttempts), 30000)
    // "Full jitter": anywhere up to the backoff, so the clients a deploy
    // disconnects together don't all reconnect together (SYNC-G-1108).
    const delay = Math.max(MIN_RECONNECT_DELAY_MS, Math.random() * backoff)
    // Cap the counter so it doesn't grow unbounded during long offline
    // stretches. The delay itself is already saturated well before this.
    reconnectAttempts = Math.min(reconnectAttempts + 1, 32)
    console.info(
      `[WebSocket] Reconnect attempt ${reconnectAttempts} scheduled in ${Math.round(delay)}ms`
    )

    // connect() does nothing once signed out
    reconnectTimeout = setTimeout(() => void connect(), delay)
  }

  function reconnect(): void {
    stopConnecting()
    cleanup()

    void connect()
  }

  // Named ref so removeEventListener can target it exactly.
  // Registered in connect() and removed in disconnect().
  const onOnline = (): void => {
    if (state.value !== 'authenticated') {
      reconnect()
    }
  }

  // Unlike `online`, an `offline` event is trustworthy: the browser has no
  // network at all. Drop the socket now instead of waiting for the pong
  // watchdog, so nothing treats a dead connection as working meanwhile.
  // The `online` event (or the backoff) brings it back.
  const onOffline = (): void => {
    if (socket) {
      recordConnection('disconnected', 'offline')
      cleanup()
      scheduleReconnect()
    }
  }

  // A visible tab pulls on becoming visible, at most this often: pokes
  // lost while it was frozen leave it stale with nothing else to catch it
  // up. A quiet connection pulls too, in case a poke was lost while it
  // stayed visible (pinned tab, kiosk).
  const VISIBILITY_PULL_MIN_INTERVAL_MS = 60_000
  const QUIET_PULL_AFTER_MS = 60_000
  let lastVisibilityPullAt = 0

  function requestVisibilityReconciliation(): void {
    const now = Date.now()
    if (now - lastVisibilityPullAt >= VISIBILITY_PULL_MIN_INTERVAL_MS) {
      lastVisibilityPullAt = now
      pullFollowedScopes()
    }
  }

  // Sync health reports go out on the ping tick, at most this often
  const REPORT_FLUSH_INTERVAL_MS = 60_000
  let lastReportFlushAt = 0

  function flushReportsIfDue(): void {
    if (Date.now() - lastReportFlushAt >= REPORT_FLUSH_INTERVAL_MS) {
      lastReportFlushAt = Date.now()
      void reportBacklogAndFlush()
    }
  }

  async function reportBacklogAndFlush(): Promise<void> {
    const { useCommandQueueStore } = await import('./commandQueue')
    await useCommandQueueStore().reportBacklog()
    await flushSyncReports(clientId ?? undefined)
  }

  function pullIfQuiet(): void {
    if (Date.now() - lastSyncMessageAt >= QUIET_PULL_AFTER_MS) {
      lastSyncMessageAt = Date.now()
      pullFollowedScopes()
    }
  }

  // A tab that was frozen or throttled in the background may resume on a
  // socket the server has already pruned (or that died without an onclose).
  // Probe liveness immediately instead of waiting up to 10s for the next
  // interval tick — the pong watchdog (or the server closing an
  // unregistered connection) then forces a reconnect within seconds.
  //
  // If the close was already noticed while backgrounded, don't sit out the
  // rest of the reconnect backoff — the user is looking at the app again,
  // reconnect now. A 'connecting' attempt is left alone: it is already on
  // its way, or its own timeouts end it, and starting over would only ask
  // for a second ticket.
  const onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') return
    if (state.value === 'authenticated') {
      sendPingWithWatchdog()
      requestVisibilityReconciliation()
    } else if (state.value === 'disconnected') {
      reconnect()
    }
  }

  function disconnect(): void {
    window.removeEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
    document.removeEventListener('visibilitychange', onVisibilityChange)

    stopConnecting()
    cleanup()

    hasSynced.value = false
    hasCachedData.value = false
    connectionFailed.value = false
  }

  function $reset(): void {
    disconnect()
    syncTimestamps.clear()
    for (const serverScope of cacheLoads.keys()) {
      leaveScope(serverScope)
    }
    cursors.clear()
    syncProblems.value = []
    connectionHistory.value = []
    overwrites.value = 0
    changedBy.value = {}
    incomplete.value = {}
    // Stryker disable next-line ArrayDeclaration: no scope has that name
    loadedScopes.value = []
    userId.value = null
    clientId = null
    lastVisibilityPullAt = 0
    lastVerifyAt = 0
  }

  return {
    state,
    hasSynced,
    hasCachedData,
    connectionFailed,
    gitSha,
    connect,
    reconnect,
    disconnect,
    openWorkspace,
    hasArrived,
    getSyncedAt,
    restoreSyncTimestamp,
    syncProblems,
    possiblyStale,
    connectionHistory,
    overwrites,
    caughtUpScopes,
    catchUp,
    lastContactAt,
    roundTripMs,
    changedBy,
    userId: computed(() => userId.value),
    getCursor,
    cursorEntries,
    restoreCursor,
    serverScopeOf,
    getClientId,
    setClientId,
    follows,
    pullScope: (scope: string) => pull(scope),
    verifyWorkspace,
    rebuildFromServer,
    isComplete,
    isEventComplete,
    $reset,
  }
})
