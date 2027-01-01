import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { checkForServiceWorkerUpdate } from '@/api/swUpdate'
import { handleUpdateRequired, updateRequired } from '@/api/updateRequired'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { useObjectPoolStore } from './objectPool'
import { createScopeStates, type CacheLoad } from './scopeStates'
import { useWorkspaceStore } from './workspace'
import { useNotificationsStore } from './notifications'
import { Scope } from '@/api/scope'
import { startReadingCache } from '@/api/cachedScope'
import { writesDone } from '@/api/cacheWrites'
import type { SyncState } from '@/api/poolDb'
import { emitCursorDropped, emitSyncApplied } from '@/api/syncEvents'
import { restartPage } from '@/api/restartPage'
import { statusOf } from '@/api/networkError'
import { storageOwner } from '@/api/storageOwner'
import { checksumOf } from '@/api/checksum'
import { reportSyncEvent, flushSyncReports } from '@/api/syncReporter'
import type { PoolObject } from '@/types/pool'
import type { DeletedObject } from '@/types/poolUpdate'

type ConnectionState = 'disconnected' | 'connecting' | 'authenticated'

// Protocol 3: the answer to a pull or a poke, for one scope
// (doc/sync/protocol-redesign.md, section 2). Cursors are opaque.
interface PullMessage {
  type: 'sync'
  // As the server names it (see Scope.fromServer)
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
  // Server changes this client couldn't apply (SYNC-G-317), for
  // diagnostics; while any remain, local state may be out of date
  const syncProblems = ref<
    { scope: Scope; objectType: string; id: string; error: string }[]
  >([])
  const possiblyStale = computed(() => syncProblems.value.length > 0)
  // Who last changed each object, and when this client learned of it
  // (SYNC-G-1004); per device, not persisted
  const changedBy = ref<Record<string, { userId: string; at: number }>>({})
  // Whether there has been something to show: a sync, cached data, or a failed
  // connection to tell about. The layout shows its loader until then. It never
  // goes back during the session, as the loader takes away the page with what
  // was typed in it (SYNC-G-1013).
  const appShown = ref(false)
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

  // A record for every workspace the user is in, whichever is showing
  const scopes = createScopeStates()
  // Whether the server said the user is in no workspace
  const isInNone = ref(false)
  // Whether the server sent any of the workspace that is showing
  const hasSynced = computed(() => {
    const workspaceId = useWorkspaceStore().currentWorkspaceId
    if (workspaceId === null) {
      return isInNone.value
    } else {
      return scopes.find(Scope.workspace(workspaceId))?.hasSynced ?? false
    }
  })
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

  // A stuck IndexedDB must not keep a workspace from loading: after this
  // long it comes from the server, whole
  const CACHE_LOAD_LIMIT_MS = 5_000

  let isLoadingInTurn = false

  // Loads the workspaces this client doesn't hold yet, one after the other, so
  // that many of them don't get in the way of the one that is showing. They
  // are followed from now on, and their pulls wait until they are loaded.
  function openInTurn(workspaceIds: string[]): void {
    for (const id of workspaceIds) {
      const scope = Scope.workspace(id)
      if (!scopes.find(scope)) {
        scopes.startCacheLoad(scope).isWaiting = true
      }
    }
    void loadInTurn()
  }

  async function loadInTurn(): Promise<void> {
    if (!isLoadingInTurn) {
      isLoadingInTurn = true
      let next = nextToLoad()
      while (next !== null) {
        await loadThenPull(next)
        next = nextToLoad()
      }
      isLoadingInTurn = false
    }
  }

  function nextToLoad(): string | null {
    const next = scopes.workspaceScopes().find(isWaitingToLoad)
    if (next) {
      return Scope.workspaceId(next)
    } else {
      return null
    }
  }

  function isWaitingToLoad(scope: Scope): boolean {
    return scopes.find(scope)?.cacheLoad?.isWaiting ?? false
  }

  // Shows a workspace from the cache, then pulls what changed since. The
  // cursor belongs to the objects in memory, so it comes from the cache with
  // them, and pulls wait for it: an answer that came before the objects
  // could not remove those deleted meanwhile (SYNC-G-303).
  async function loadThenPull(workspaceId: string): Promise<void> {
    const scope = Scope.workspace(workspaceId)
    const load = scopes.find(scope)?.cacheLoad ?? scopes.startCacheLoad(scope)
    load.isWaiting = false
    let limit: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      loadWorkspaceFromCache(workspaceId, load),
      new Promise<void>((resolve) => {
        limit = setTimeout(resolve, CACHE_LOAD_LIMIT_MS)
      }),
    ])
    clearTimeout(limit)
    // Not when the user left it meanwhile, or left it and came back
    if (scopes.find(scope)?.cacheLoad === load) {
      load.holdsPulls = false
      pull(scope, load.verify)
      for (const requestId of load.requestIds) {
        pull(scope, false, requestId)
      }
    }
  }

  async function loadWorkspaceFromCache(
    workspaceId: string,
    load: CacheLoad
  ): Promise<void> {
    const pool = useObjectPoolStore()
    const scope = Scope.workspace(workspaceId)
    // Before the waiting changes, as one can be refused while they are read
    const reading = startReadingCache()
    // Before the cache, so the values from before a change don't show for a
    // moment
    await showWaitingChanges(workspaceId)
    try {
      await writesDone()
      if (!load.overtaken) {
        const cache = await reading.begin()
        const syncStates = await cache.load(
          [scope],
          () => load.overtaken,
          (_, objects) =>
            pool.importObjects(objects, { scope, fromCache: true })
        )
        syncStates.forEach(restoreScope)
      }
    } catch {
      // IndexedDB unavailable: the server sends the scope whole
    } finally {
      reading.stop()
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

  // Ends a scope's load from the cache: the server's state is newer
  function overtakeCacheLoad(scope: Scope): void {
    const load = scopes.find(scope)?.cacheLoad
    if (load) {
      load.overtaken = true
    }
  }

  // The workspace leaves memory, and stays cached.
  // Its objects go first, as those that still have to be stored are stored
  // with the cursor (see poolPersistence).
  function leaveScope(scope: Scope): void {
    useObjectPoolStore().clearScope(scope)
    forgetCopy(scope)
  }

  // What was known of a copy goes with it, or it would be taken for that of
  // the next one
  function forgetCopy(scope: Scope): void {
    const state = scopes.find(scope)
    if (state?.isFollowed) {
      send({ type: 'unfollow', scope: Scope.toServer(scope, userId.value) })
    }
    if (state?.cacheLoad) {
      state.cacheLoad.overtaken = true
      state.cacheLoad.requestIds.forEach(caughtUpWith)
    }
    scopes.forget(scope)
  }

  function pull(scope: Scope, verify = false, requestId?: string): void {
    const load = scopes.find(scope)?.cacheLoad
    if (load?.holdsPulls) {
      load.verify ||= verify
      if (requestId) load.requestIds.push(requestId)
    } else {
      sendPull(scope, verify, requestId)
    }
  }

  function sendPull(scope: Scope, verify: boolean, requestId?: string): void {
    const cursor = scopes.find(scope)?.cursor ?? null
    scopes.update(scope, { isFollowed: true })
    const message: Record<string, unknown> = {
      type: 'pull',
      scope: Scope.toServer(scope, userId.value),
      cursor,
    }
    if (clientId) message.clientId = clientId
    if (verify) message.verify = true
    // Stryker disable next-line ConditionalExpression: JSON leaves out an undefined requestId
    if (requestId) message.requestId = requestId
    if (cursor === null && holdsNothingFor(scope)) {
      message.firstLoad = true
      // What the user opened comes first (SYNC-S-016)
      const focus = deepLinkedEventId()
      if (focus && Scope.workspaceId(scope)) message.focusEventId = focus
    }
    send(message)
  }

  // Pulls waiting for their answer to apply, by the name they gave
  const catchingUp = new Map<string, () => void>()

  // Resolves once this client has caught up with the server as it was
  // when asked, for example before saying a deep link's object doesn't
  // exist (SYNC-G-1009). Without a connection there is nothing to wait for.
  function catchUp(scope: Scope): Promise<void> {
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

  function holdsNothingFor(scope: Scope): boolean {
    return useObjectPoolStore().serverObjectsIn(scope).length === 0
  }

  // Compares the server's checksum with this client's copy of the scope,
  // and resets the scope when they differ. Skipped while local work is
  // unconfirmed, since local state then differs on purpose.
  async function verifyChecksum(scope: Scope, checksum: string): Promise<void> {
    const pool = useObjectPoolStore()
    if (pool.hasUnconfirmedWork()) return
    const local = await checksumOf(verifiedObjectsIn(scope))
    if (local !== checksum) {
      // Stryker disable next-line CallExpression: logging only
      console.warn(
        // Stryker disable next-line StringLiteral: log text
        `[WebSocket] ${scope} differs from the server; resetting it`
      )
      reportSyncEvent('divergence', { scopeKind: kindOf(scope) })
      dropCursor(scope)
      // The user may have left the workspace meanwhile
      if (follows(scope)) pull(scope)
    }
  }

  // As the server calls it, for the reports
  function kindOf(scope: Scope): string {
    if (Scope.workspaceId(scope)) {
      return 'workspace'
    } else {
      return 'user'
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

  function follows(scope: Scope): boolean {
    return followedScopes().includes(scope)
  }

  // The workspace that is showing comes first, as the server answers in order
  function followedScopes(): Scope[] {
    const followed = new Set<Scope>()
    if (userId.value) followed.add(Scope.personal())
    const wsId = useWorkspaceStore().currentWorkspaceId
    if (wsId) followed.add(Scope.workspace(wsId))
    scopes.workspaceScopes().forEach((scope) => followed.add(scope))
    return [...followed]
  }

  // Whether everything the user may see has arrived (SYNC-G-1009), and not only
  // the workspace that is showing
  const isAllCaughtUp = computed(() =>
    followedScopes().every((scope) => scopes.find(scope)?.isCaughtUp)
  )

  // Repair (SYNC-G-804): forget every cursor, so each followed scope comes
  // back whole and replaces the local copy
  function rebuildFromServer(): void {
    followedScopes().forEach(dropCursor)
    // Caught up again once each rebuild has arrived whole (SYNC-G-801)
    scopes.forgetCaughtUp()
    pullFollowedScopes()
  }

  // Checks the workspace that is showing against the server now
  function verifyWorkspace(): void {
    const wsId = useWorkspaceStore().currentWorkspaceId
    if (wsId) pull(Scope.workspace(wsId), true)
  }

  function pullFollowedScopes(): void {
    const verify = Date.now() - lastVerifyAt >= VERIFY_INTERVAL_MS
    if (verify) lastVerifyAt = Date.now()
    for (const scope of followedScopes()) {
      pull(scope, verify)
    }
  }

  function getCursor(scope: Scope): string | undefined {
    return scopes.find(scope)?.cursor ?? undefined
  }

  // So the next pull brings the scope whole, also when the user leaves the
  // workspace or the app before its answer
  function dropCursor(scope: Scope): void {
    const state = scopes.find(scope)
    if (state) {
      state.cursor = null
      if (state.cacheLoad) state.cacheLoad.needsWhole = true
    }
    emitCursorDropped(scope)
  }

  // What was stored of a scope is in memory again. Its cursor is null when it
  // has to load whole, and a copy without one isn't known to be complete.
  function restoreScope({ scope, syncedAt, cursor }: SyncState): void {
    // Stryker disable next-line ConditionalExpression: an unknown time reads as none
    if (syncedAt) {
      scopes.update(scope, { syncedAt })
    }
    if (cursor !== undefined) {
      if (scopes.find(scope)?.cacheLoad?.needsWhole) {
        scopes.update(scope, { isLoaded: true, cursor: null })
      } else {
        scopes.update(scope, { isLoaded: true, cursor })
      }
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
    return scopes.find(Scope.workspace(workspaceId))?.syncedAt ?? undefined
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
    scopes.forgetFollowed()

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
      // is visible even when nothing has synced or was cached.
      console.warn('[WebSocket] Ticket fetch failed', e)
      appShown.value = true
    }
    scheduleReconnect()
  }

  function handleMessage(raw: string): void {
    lastContactAt.value = Date.now()
    // The server is there. On a slow connection its pong can be behind
    // others, as it answers in order.
    clearTimeout(pongTimeout)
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
        const scope = scopeOf(message)
        // Stryker disable next-line ConditionalExpression: a message without one isn't applied, so can't fail
        if (scope) {
          syncProblems.value = [
            ...syncProblems.value,
            {
              scope,
              objectType: 'message',
              id: '',
              error: String(error),
            },
          ]
        }
      }
    }
  }

  // Null when it isn't one of this user's
  function scopeOf(message: PullMessage | SyncErrorMessage): Scope | null {
    // Stryker disable next-line StringLiteral: no scope has a made-up name
    return Scope.fromServer(message.scope ?? '', userId.value)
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
    const scope = scopeOf(message)
    const id = scope && Scope.workspaceId(scope)
    if (id) {
      const name = useObjectPoolStore().get('workspace', id)?.name
      loseAccess(id, name ?? 'a workspace', false)
    }
  }

  function handlePong(message: PongMessage): void {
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
    scopes.forgetCaughtUp()
    gitSha.value = null

    // No workspaces → no workspace sync will ever arrive; the personal
    // sync is all there is, so don't hold the loading screen for more.
    if (message.workspaceIds.length === 0) {
      markInNone()
    }

    // Initialize workspace selection, then bring every followed scope up
    // to date from its cursor; the server then pokes as they change.
    const workspaces = useWorkspaceStore()
    const before = workspaces.currentWorkspaceId
    workspaces.initialize(message.workspaceIds)
    const after = workspaces.currentWorkspaceId
    userId.value = message.userId
    forgetAllBut(message.workspaceIds)
    // At a start, which has read the cache already, it is only pulled, unless
    // it still waits for others to load
    if (after !== null) {
      const hasMoved = before !== null && before !== after
      if (hasMoved || isWaitingToLoad(Scope.workspace(after))) {
        openWorkspace(after)
      }
    }
    lastSyncMessageAt = Date.now()
    if (lastVerifyAt === 0) lastVerifyAt = Date.now()
    pullFollowedScopes()
    openInTurn(message.workspaceIds)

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
    const scope = scopeOf(message)
    // On its way when the user lost that workspace
    if (scope === null || !follows(scope)) {
      if (message.requestId) {
        caughtUpWith(message.requestId)
      }
      return
    }
    const state = scopes.find(scope)
    const held = state?.cursor ?? null
    // The second part of a first load follows on from its first, and from
    // no cursor; without that first part, half the scope would be missing
    const isLostPart = message.from === null && !state?.firstPart
    if (!message.reset && (message.from !== held || isLostPart)) {
      pull(scope, false, message.requestId)
      return
    }

    overtakeCacheLoad(scope)
    const wsId = Scope.workspaceId(scope)

    // Advance before applying, since persistence reads the cursor when the
    // replace fires. The first part of a first load has no cursor yet, and
    // replaces whatever the one held described, so its second part (from
    // no cursor) follows on from it.
    if (message.to !== null || message.reset) {
      scopes.update(scope, { cursor: message.to })
    }
    if (message.complete === false) {
      scopes.update(scope, {
        syncedAt: message.syncedAt,
        firstPart: {
          // Stryker disable next-line ArrayDeclaration: no collection has that name
          types: message.completeTypes ?? [],
          eventId: message.completeEventId ?? null,
        },
      })
    } else {
      scopes.update(scope, {
        syncedAt: message.syncedAt,
        isLoaded: true,
        isCaughtUp: true,
        firstPart: null,
      })
    }
    if (wsId) {
      useWorkspaceStore().markRegained(wsId)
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
    // Coming whole, it doesn't name the losses, but the list on connecting
    // told which they are
    if (!wsId && message.reset) {
      const workspaces = useWorkspaceStore()
      for (const { id, name } of useObjectPoolStore().getAll('workspace')) {
        if (!workspaces.isYours(id)) {
          lostNames.set(id, name)
        }
      }
    }

    // A change this client can't apply doesn't stop the rest (SYNC-G-317):
    // it is recorded, and the scope counts as possibly out of date until a
    // reset of it applies cleanly.
    const pool = useObjectPoolStore()
    if (message.reset) {
      clearProblems(scope)
    }
    overwrites.value += message.objects.filter(
      (o) =>
        o.objectType === 'notification' &&
        (o as { kind?: unknown }).kind === 'change_overwritten' &&
        pool.getServer('notification', o.id) === undefined
    ).length
    const known = message.objects.filter((o) => {
      if (pool.isKnownType(o.objectType)) return true
      recordProblem(scope, o, 'unknown object type')
      // Stryker disable next-line BooleanLiteral: the pool skips types it doesn't know
      return false
    })
    if (message.reset) {
      applyTolerantly(scope, { kind: 'replace', objects: known })
    } else {
      applyTolerantly(scope, {
        kind: 'merge',
        objects: known,
        deleted: message.deleted,
      })
    }

    // A split first load says it for all of its parts at the last one
    if (message.complete !== false) {
      const upTo = message.confirmedUpTo ?? 0
      const confirmed = message.confirmedMutations ?? []
      pool.forgetProcessedCreates(scope, Math.max(upTo, ...confirmed))
    }
    if (wsId) {
      scopes.update(scope, { hasSynced: true })
      appShown.value = true
    }
    for (const [lostId, name] of lostNames) {
      loseAccess(lostId, name, message.changedBy?.[lostId] === userId.value)
    }
    // Left in no workspace, so no workspace sync is coming to wait for
    if (!wsId && useWorkspaceStore().currentWorkspaceId === null) {
      markInNone()
    }
    // One the user was added to, or created
    if (!wsId) {
      const theirs = message.objects.filter(
        (object) => object.objectType === 'workspace'
      )
      openInTurn(theirs.map((workspace) => workspace.id))
    }
    if (message.checksum) {
      void verifyChecksum(scope, message.checksum)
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
        scope,
        confirmedMutations: message.confirmedMutations ?? [],
        reset: message.reset,
        confirmedUpTo: message.confirmedUpTo,
      })
    }
  }

  // The user can no longer see a workspace (SYNC-G-701): its data leaves
  // memory and storage, and the user is told why, including when it was
  // their own change (SYNC-S-028)
  function loseAccess(workspaceId: string, name: string, byMe: boolean): void {
    const scope = Scope.workspace(workspaceId)
    useObjectPoolStore().forgetScope(scope)
    forgetCopy(scope)
    clearProblems(scope)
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
          recordProblem(scope, object, String(e))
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
    scope: Scope,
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

  function markInNone(): void {
    isInNone.value = true
    appShown.value = true
  }

  function clearProblems(scope: Scope): void {
    syncProblems.value = syncProblems.value.filter((p) => p.scope !== scope)
  }

  // The user goes to a workspace: when it still waits to load, it goes first
  function openWorkspace(workspaceId: string): void {
    const scope = Scope.workspace(workspaceId)
    if (!scopes.find(scope) || isWaitingToLoad(scope)) {
      void loadThenPull(workspaceId)
    }
  }

  // From storage too (SYNC-G-701): the user's own data, when it comes whole,
  // doesn't say which workspaces they lost
  function forgetAllBut(workspaceIds: string[]): void {
    for (const scope of scopes.workspaceScopes()) {
      const workspaceId = Scope.workspaceId(scope)
      if (workspaceId !== null && !workspaceIds.includes(workspaceId)) {
        // One made here that the server hasn't received yet isn't lost
        if (!useObjectPoolStore().isTemp(workspaceId)) {
          useWorkspaceStore().markDropped(workspaceId)
        }
        useObjectPoolStore().forgetScope(scope)
        forgetCopy(scope)
      }
    }
  }

  function send(data: object): void {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(data))
    }
  }

  function sendPingWithWatchdog(): void {
    // Pongs come in order, so the next one answers the oldest ping
    pingSentAt ??= Date.now()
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
    pingSentAt = null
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

  // Sync health reports go out on the ping tick, at most this often. The first
  // tick after a start sends them, as the app may not stay open for long.
  const REPORT_FLUSH_INTERVAL_MS = 60_000
  let lastReportFlushAt = 0

  function flushReportsIfDue(): void {
    // A clock that was set back would otherwise stop the reports until it
    // catches up
    const sinceLast = Math.abs(Date.now() - lastReportFlushAt)
    if (sinceLast >= REPORT_FLUSH_INTERVAL_MS) {
      lastReportFlushAt = Date.now()
      void reportBacklogAndFlush()
    }
  }

  async function reportBacklogAndFlush(): Promise<void> {
    const { useCommandQueueStore } = await import('./commandQueue')
    try {
      await useCommandQueueStore().reportBacklog()
    } catch (error) {
      console.error('Could not read the queue:', error)
    }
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

    scopes.forgetSynced()
    isInNone.value = false
  }

  function $reset(): void {
    disconnect()
    appShown.value = false
    scopes.names().forEach(forgetCopy)
    syncProblems.value = []
    connectionHistory.value = []
    overwrites.value = 0
    changedBy.value = {}
    userId.value = null
    clientId = null
    lastVisibilityPullAt = 0
    lastReportFlushAt = 0
    lastVerifyAt = 0
  }

  return {
    state,
    hasSynced,
    appShown,
    gitSha,
    connect,
    reconnect,
    disconnect,
    openWorkspace,
    openInTurn,
    leaveWorkspace: (id: string) => leaveScope(Scope.workspace(id)),
    // A start that is still reading the cache asks this before it adds a
    // scope: then the server was first, and what the cache holds is older
    hasArrived: scopes.hasArrived,
    getSyncedAt,
    syncProblems,
    possiblyStale,
    connectionHistory,
    overwrites,
    caughtUpScopes: scopes.caughtUpScopes,
    isAllCaughtUp,
    catchUp,
    lastContactAt,
    roundTripMs,
    changedBy,
    userId: computed(() => userId.value),
    getCursor,
    cursorEntries: scopes.cursorEntries,
    restoreScope,
    getClientId,
    setClientId,
    follows,
    pullScope: (scope: Scope) => pull(scope),
    verifyWorkspace,
    rebuildFromServer,
    isComplete: scopes.isComplete,
    dropCursor,
    isEventComplete: scopes.isEventComplete,
    $reset,
  }
})
