import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { checkForServiceWorkerUpdate } from '@/api/swUpdate'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { useObjectPoolStore } from './objectPool'
import { useWorkspaceStore } from './workspace'
import { useNotificationsStore } from './notifications'
import { Scope } from '@/api/scope'
import { emitSyncApplied } from '@/api/syncEvents'
import { checksumOf } from '@/api/checksum'
import { reportSyncEvent, flushSyncReports } from '@/api/syncReporter'
import type { PoolMember, PoolObject } from '@/types/pool'
import type { DeletedObject } from '@/types/poolUpdate'

type ConnectionState =
  'disconnected' | 'connecting' | 'connected' | 'authenticated'

interface BroadcastMessage {
  type: 'broadcast'
  // Workspace-audience broadcasts carry workspaceId; user-audience ones omit
  // it (the connection itself is the audience identifier).
  workspaceId?: string
  action: 'update' | 'delete'
  data: {
    objects?: PoolObject[]
    deleted?: DeletedObject[]
  }
}

interface SyncMessage {
  type: 'sync'
  data: {
    syncType?: 'full' | 'partial' | 'personal'
    syncedAt?: string
    // The workspace this sync is for, tagged by the server. Absent on
    // personal syncs (and on payloads from servers that predate the tag).
    workspaceId?: string
    objects: PoolObject[]
    deleted?: DeletedObject[]
  }
}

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
  // Of the scope's state at `to`, when the pull asked for it
  checksum?: string
  // Object id => the user whose change it carries (SYNC-G-1004)
  changedBy?: Record<string, string>
  // false on the first part of a first load (SYNC-G-204), which carries
  // no cursor; completeTypes then lists the collections it completes
  complete?: boolean
  completeTypes?: string[] | null
}

interface AuthenticatedMessage {
  type: 'authenticated'
  userId: string
  workspaceIds: string[]
  initialWorkspaceId?: string
}

interface ServerMessage {
  type: string
  workspaceId?: string
  action?: string
  data?: unknown
  userId?: string
  workspaceIds?: string[]
  message?: string
}

export const useWebSocketStore = defineStore('websocket', () => {
  const state = ref<ConnectionState>('disconnected')
  const workspaceIds = ref<string[]>([])
  const hasSynced = ref(false)
  // Server changes this client couldn't apply (SYNC-G-317), for
  // diagnostics; while any remain, local state may be out of date
  const syncProblems = ref<
    { scope: string; objectType: string; id: string; error: string }[]
  >([])
  const possiblyStale = computed(() => syncProblems.value.length > 0)
  // Who last changed each object, and when this client learned of it
  // (SYNC-G-1004); per device, not persisted
  const changedBy = ref<Record<string, { userId: string; at: number }>>({})
  const hasCachedData = ref(false)
  // Set to true when ticket fetch fails so the loading screen exits and the
  // connection badge becomes visible even before a first successful sync.
  const connectionFailed = ref(false)

  // Track last sync timestamp per workspace for partial sync
  const syncTimestamps = new Map<string, string>()
  // Last *full* sync per workspace. A full sync is the only authoritative
  // repair for drift — missed broadcasts, lost tombstones, leftover zombies
  // — so partial syncs are only trusted while the last full sync is fresh.
  const fullSyncTimestamps = new Map<string, string>()

  // Per server scope ("user:<id>", "workspace:<id>"): the cursor of the
  // last message applied. Only the server reads it (SYNC-G-318).
  const cursors = new Map<string, string>()
  let userId: string | null = null
  const currentUserId = ref<string | null>(null)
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

  function pull(scope: string, verify = false): void {
    if (scope.startsWith('workspace:')) pulledWorkspaceScopes.add(scope)
    const message: Record<string, unknown> = {
      type: 'pull',
      scope,
      cursor: cursors.get(scope) ?? null,
    }
    if (clientId) message.clientId = clientId
    if (verify) message.verify = true
    if (!cursors.has(scope) && holdsNothingFor(scope)) {
      message.firstLoad = true
      // What the user opened comes first (SYNC-S-016)
      const focus = deepLinkedEventId()
      if (focus && scope.startsWith('workspace:')) message.focusEventId = focus
    }
    send(message)
  }

  function deepLinkedEventId(): string | null {
    const match = /^\/events\/([0-9a-f-]{36})(\/|$)/.exec(
      window.location.pathname
    )
    return match ? match[1]! : null
  }

  function holdsNothingFor(serverScope: string): boolean {
    const scope = serverScope.startsWith('workspace:')
      ? Scope.workspace(serverScope.slice('workspace:'.length))
      : Scope.personal()
    return useObjectPoolStore().serverObjectsIn(scope).length === 0
  }

  // Scopes whose first load is still arriving, with the collections that
  // already have (SYNC-G-206)
  const incomplete = ref<Record<string, string[]>>({})

  // Scopes that have arrived whole at least once, from the server or the
  // cache
  const loadedScopes = ref<string[]>([])

  function markLoaded(serverScope: string): void {
    if (!loadedScopes.value.includes(serverScope)) {
      loadedScopes.value = [...loadedScopes.value, serverScope]
    }
  }

  function isComplete(serverScope: string, objectType?: string): boolean {
    const arrived = incomplete.value[serverScope]
    if (arrived) return objectType !== undefined && arrived.includes(objectType)
    return loadedScopes.value.includes(serverScope)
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
    const local = await checksumOf(pool.serverObjectsIn(scope))
    if (local !== checksum) {
      console.warn(
        `[WebSocket] ${serverScope} differs from the server; resetting it`
      )
      reportSyncEvent('divergence', { scopeKind: serverScope.split(':')[0]! })
      cursors.delete(serverScope)
      pull(serverScope)
    }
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
    if (userId) scopes.push(`user:${userId}`)
    const wsId = useWorkspaceStore().currentWorkspaceId
    if (wsId) scopes.push(`workspace:${wsId}`)
    return scopes
  }

  // Repair (SYNC-G-804): forget every cursor, so each followed scope comes
  // back whole and replaces the local copy
  function rebuildFromServer(): void {
    cursors.clear()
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
      pull(scope, verify && scope.startsWith('workspace:'))
    }
  }

  function sendWorkspaceSyncRequest(workspaceId: string): void {
    pull(`workspace:${workspaceId}`)
  }

  // The server scope behind a pool scope, or null for the personal scope
  // before the user is known.
  function serverScopeOf(poolScope: Scope): string | null {
    const wsId = Scope.workspaceId(poolScope)
    if (wsId) return `workspace:${wsId}`
    return userId ? `user:${userId}` : null
  }

  function cursorEntries(): [string, string][] {
    return [...cursors.entries()]
  }

  function getCursor(scope: string): string | undefined {
    return cursors.get(scope)
  }

  function restoreCursor(scope: string, cursor: string): void {
    // Restored with the cached data it describes
    markLoaded(scope)
    cursors.set(scope, cursor)
  }

  function restoreTimestamp(
    map: Map<string, string>,
    workspaceId: string,
    previous: string | undefined
  ): void {
    if (previous === undefined) {
      map.delete(workspaceId)
    } else {
      map.set(workspaceId, previous)
    }
  }

  let socket: WebSocket | null = null
  let reconnectTimeout: ReturnType<typeof setTimeout> | null = null
  let pingInterval: ReturnType<typeof setInterval> | null = null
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
  let pongTimeout: ReturnType<typeof setTimeout> | null = null
  const PING_INTERVAL_MS = 10_000
  const PONG_TIMEOUT_MS = 5_000
  let reconnectAttempts = 0
  const MIN_RECONNECT_DELAY_MS = 500
  const gitSha = ref<string | null>(null)
  // When the server was last heard from, and how long the last ping took
  // to be answered: measured reachability (SYNC-G-1002)
  const lastContactAt = ref<number | null>(null)
  const roundTripMs = ref<number | null>(null)
  let pingSentAt: number | null = null

  const isConnected = computed(() => state.value === 'authenticated')
  const isReconnecting = computed(
    () => hasSynced.value && state.value !== 'authenticated'
  )

  function getSyncedAt(workspaceId: string): string | undefined {
    return syncTimestamps.get(workspaceId)
  }

  function restoreSyncTimestamp(workspaceId: string, syncedAt: string): void {
    syncTimestamps.set(workspaceId, syncedAt)
  }

  function getFullSyncedAt(workspaceId: string): string | undefined {
    return fullSyncTimestamps.get(workspaceId)
  }

  function restoreFullSyncTimestamp(
    workspaceId: string,
    syncedAt: string
  ): void {
    fullSyncTimestamps.set(workspaceId, syncedAt)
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
    } catch (e) {
      state.value = 'disconnected'
      throw e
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
    // Don't connect if not authenticated (cookie-based, no token to check)
    const { useAuthStore } = await import('./auth')
    const authStore = useAuthStore()
    if (!authStore.isAuthenticated) return

    // If already connecting or connected, skip
    if (state.value !== 'disconnected') return

    connectionFailed.value = false
    state.value = 'connecting'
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
        cleanup()
        scheduleReconnect()
      }

      socket.onerror = (event) => {
        console.warn('[WebSocket] Error', event)
        // Reset state so the close handler (or reconnect logic) can proceed.
        // Without this, a socket error without a close event leaves state stuck.
        if (state.value === 'authenticated' || state.value === 'connecting') {
          state.value = 'disconnected'
        }
      }
    } catch (e) {
      state.value = 'disconnected'
      // 401 from ws-ticket means session expired — the API client
      // triggers handleSessionExpired, so just bail out here
      if (
        typeof e === 'object' &&
        e !== null &&
        'status' in e &&
        (e as { status: number }).status === 401
      ) {
        return
      }
      // Surface the failure: exit the loading screen so the connection badge
      // is visible even when hasSynced and hasCachedData are both false.
      console.warn('[WebSocket] Ticket fetch failed', e)
      connectionFailed.value = true
      scheduleReconnect()
    }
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

    switch (message.type) {
      case 'authenticated':
        handleAuthenticated(message as unknown as AuthenticatedMessage)
        break
      case 'sync':
        handleSync(message as unknown as SyncMessage | PullMessage)
        break
      case 'sync_error':
        handleSyncError(message as unknown as { scope?: string })
        break
      case 'broadcast':
        handleBroadcast(message as unknown as BroadcastMessage)
        break
      case 'pong':
        handlePong(message as unknown as { type: 'pong'; gitSha?: string })
        break
      case 'session_revoked':
        handleSessionRevoked()
        break
      case 'update_required':
        handleUpdateRequiredMessage()
        break
      case 'error':
        console.warn('[WebSocket] Server error:', message.message)
        break
    }
  }

  // The server refuses a scope the user may not follow; for a workspace
  // that means access was lost
  function handleSyncError(message: { scope?: string }): void {
    console.warn('[WebSocket] Sync refused:', message.scope)
    const scope = message.scope ?? ''
    if (scope.startsWith('workspace:')) {
      const id = scope.slice('workspace:'.length)
      const name = useObjectPoolStore().get('workspace', id)?.name
      loseAccess(id, name ?? 'a workspace', false)
    }
  }

  function handlePong(message: { type: 'pong'; gitSha?: string }): void {
    // Server is alive — clear any armed pong timeout before doing anything
    // else, so a slow gitSha handler can't accidentally let the timeout fire.
    if (pongTimeout !== null) {
      clearTimeout(pongTimeout)
      pongTimeout = null
    }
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

  async function handleUpdateRequiredMessage(): Promise<void> {
    console.warn('[WebSocket] Server requires a newer client — updating')
    const { handleUpdateRequired } = await import('@/api/updateRequired')
    await handleUpdateRequired()
  }

  async function handleSessionRevoked(): Promise<void> {
    console.warn('[WebSocket] Session revoked by another device')
    const { handleSessionExpired } = await import('@/api/sessionExpired')
    await handleSessionExpired()
  }

  function handleAuthenticated(message: AuthenticatedMessage): void {
    state.value = 'authenticated'
    reconnectAttempts = 0
    gitSha.value = null
    workspaceIds.value = message.workspaceIds

    // No workspaces → no workspace sync will ever arrive; the personal
    // sync is all there is, so don't hold the loading screen for more.
    if (message.workspaceIds.length === 0) {
      hasSynced.value = true
    }

    // Initialize workspace selection, then bring every followed scope up
    // to date from its cursor; the server then pokes as they change.
    useWorkspaceStore().initialize(message.workspaceIds)
    userId = message.userId
    currentUserId.value = message.userId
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
    import('./commandQueue').then(({ useCommandQueueStore }) => {
      const commandQueue = useCommandQueueStore()
      commandQueue.processQueue()
    })
  }

  // Applies a protocol 3 message only if it follows on from the cursor
  // this client holds (SYNC-G-312): anything else was overtaken or missed
  // one, so pull again from the cursor. A reset replaces the scope.
  function handlePull(message: PullMessage): void {
    lastSyncMessageAt = Date.now()
    const held = cursors.get(message.scope) ?? null
    if (!message.reset && message.from !== held) {
      pull(message.scope)
      return
    }

    const wsId = message.scope.startsWith('workspace:')
      ? message.scope.slice('workspace:'.length)
      : null
    const scope = wsId ? Scope.workspace(wsId) : Scope.personal()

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
        [message.scope]: message.completeTypes ?? [],
      }
    } else {
      markLoaded(message.scope)
      if (incomplete.value[message.scope]) {
        const rest = { ...incomplete.value }
        delete rest[message.scope]
        incomplete.value = rest
      }
    }
    if (wsId) {
      lostWorkspaceIds.delete(wsId)
      syncTimestamps.set(wsId, message.syncedAt)
      if (message.reset) fullSyncTimestamps.set(wsId, message.syncedAt)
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
    const roleChanged = wsId !== null && ownRoleChanged(message.objects)

    // A change this client can't apply doesn't stop the rest (SYNC-G-317):
    // it is recorded, and the scope counts as possibly out of date until a
    // reset of it applies cleanly.
    const pool = useObjectPoolStore()
    const known = message.objects.filter((o) => {
      if (pool.isKnownType(o.objectType)) return true
      recordProblem(message.scope, o, 'unknown object type')
      return false
    })
    if (message.reset) {
      clearProblems(message.scope)
      applyTolerantly(message.scope, scope, 'replace', known, [])
    } else {
      applyTolerantly(message.scope, scope, 'merge', known, message.deleted)
    }

    if (wsId) {
      hasSynced.value = true
    }
    for (const [lostId, name] of lostNames) {
      loseAccess(lostId, name, message.changedBy?.[lostId] === userId)
    }
    if (wsId && !message.reset && roleChanged) {
      // Permissions ride on every object and depend on the user's role
      // here, so a change to it means reloading the workspace (SYNC-G-702)
      cursors.delete(message.scope)
      pull(message.scope)
    }
    if (message.checksum) {
      void verifyChecksum(message.scope, scope, message.checksum)
    }
    if (message.changedBy && Object.keys(message.changedBy).length > 0) {
      const at = Date.now()
      const learned = { ...changedBy.value }
      for (const [id, user] of Object.entries(message.changedBy)) {
        learned[id] = { userId: user, at }
      }
      changedBy.value = learned
    }
    // A first load confirms once it has all arrived
    if (message.complete !== false) {
      emitSyncApplied({
        scope: message.scope,
        confirmedMutations: message.confirmedMutations ?? [],
        reset: message.reset,
      })
    }
  }

  // A profile edit touches the user's membership rows too, and only the
  // role matters here. A membership this client doesn't hold counts.
  function ownRoleChanged(objects: PoolObject[]): boolean {
    const pool = useObjectPoolStore()
    return objects.some((o) => {
      if (o.objectType !== 'member') return false
      const member = o as PoolMember
      return (
        member.userId === userId &&
        pool.get('member', member.id)?.role !== member.role
      )
    })
  }

  // Workspaces the user was told they lost, until one arrives again
  const lostWorkspaceIds = new Set<string>()

  // The user can no longer see a workspace (SYNC-G-701): its data leaves
  // memory and storage, and the user is told why, including when it was
  // their own change (SYNC-S-028)
  function loseAccess(workspaceId: string, name: string, byMe: boolean): void {
    useObjectPoolStore().clearScope(Scope.workspace(workspaceId))
    cursors.delete(`workspace:${workspaceId}`)
    syncTimestamps.delete(workspaceId)
    fullSyncTimestamps.delete(workspaceId)
    // Leaving the workspace in view also gets its next pull refused
    if (!lostWorkspaceIds.has(workspaceId)) {
      lostWorkspaceIds.add(workspaceId)
      useNotificationsStore().showInfo(
        byMe ? `You left ${name}.` : `You no longer have access to ${name}.`
      )
    }
    const workspaces = useWorkspaceStore()
    if (workspaces.currentWorkspaceId === workspaceId) {
      const next = useObjectPoolStore()
        .getAll('workspace')
        .find((w) => w.id !== workspaceId)
      if (next) void workspaces.switchWorkspace(next.id)
    }
  }

  // Applies a message in one step; if that throws, object by object, so
  // one bad change can't block the others.
  function applyTolerantly(
    serverScope: string,
    scope: Scope,
    kind: 'replace' | 'merge',
    objects: PoolObject[],
    deleted: DeletedObject[]
  ): void {
    const pool = useObjectPoolStore()
    try {
      if (kind === 'replace') {
        pool.applyUpdate(scope, { kind: 'replace', objects })
      } else {
        pool.applyUpdate(scope, { kind: 'merge', objects, deleted })
      }
    } catch {
      if (kind === 'replace') {
        pool.applyUpdate(scope, { kind: 'replace', objects: [] })
      } else if (deleted.length > 0) {
        pool.applyUpdate(scope, { kind: 'merge', deleted })
      }
      for (const object of objects) {
        try {
          pool.applyUpdate(scope, { kind: 'merge', objects: [object] })
        } catch (e) {
          recordProblem(serverScope, object, String(e))
        }
      }
    }
  }

  function recordProblem(
    scope: string,
    object: { objectType: string; id: string },
    error: string
  ): void {
    console.warn(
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

  function handleSync(message: SyncMessage | PullMessage): void {
    if ('scope' in message) {
      handlePull(message)
      return
    }
    const pool = useObjectPoolStore()
    const workspaceStore = useWorkspaceStore()

    // Personal syncs land in Scope.personal(); workspace syncs land in the
    // scope of the workspace the server tagged on the payload. Routing by
    // "current workspace at receive time" instead would misroute syncs that
    // land mid-switch or via the new-member bootstrap — and a misrouted
    // *full* sync replaces the wrong scope, wiping the workspace the user
    // is looking at. The current workspace is only a fallback for servers
    // that don't tag the payload yet.
    const isPersonal = message.data?.syncType === 'personal'
    const syncWorkspaceId =
      message.data?.workspaceId ?? workspaceStore.currentWorkspaceId
    const scope = isPersonal
      ? Scope.personal()
      : syncWorkspaceId
        ? Scope.workspace(syncWorkspaceId)
        : null
    if (!scope) return

    // Stamp cursors before applying — the persistence layer reads them
    // synchronously when a small full sync's replace event fires inside
    // applyUpdate. But revert on failure: cursors advanced past a failed
    // apply would permanently skip that window on every later partial sync.
    const stampCursors =
      message.data?.syncedAt && !isPersonal && syncWorkspaceId
    let previousSince: string | undefined
    let previousFull: string | undefined
    if (stampCursors) {
      previousSince = syncTimestamps.get(syncWorkspaceId!)
      previousFull = fullSyncTimestamps.get(syncWorkspaceId!)
      syncTimestamps.set(syncWorkspaceId!, message.data!.syncedAt!)
      if (message.data!.syncType === 'full') {
        fullSyncTimestamps.set(syncWorkspaceId!, message.data!.syncedAt!)
      }
    }

    try {
      if (message.data?.syncType === 'full') {
        pool.applyUpdate(scope, {
          kind: 'replace',
          objects: message.data.objects ?? [],
        })
      } else {
        pool.applyUpdate(scope, {
          kind: 'merge',
          objects: message.data?.objects,
          deleted: message.data?.deleted,
        })
      }
    } catch (e) {
      if (stampCursors) {
        restoreTimestamp(syncTimestamps, syncWorkspaceId!, previousSince)
        restoreTimestamp(fullSyncTimestamps, syncWorkspaceId!, previousFull)
      }
      throw e
    }

    // The personal sync is a small always-first payload; flipping hasSynced
    // on it aborted workspace cache hydration and skipped restoring pending
    // overlays. Only a workspace sync means "the workspace has synced".
    if (!isPersonal) {
      hasSynced.value = true
    }
  }

  function handleBroadcast(message: BroadcastMessage): void {
    const pool = useObjectPoolStore()
    // Workspace-audience broadcasts carry workspaceId on the envelope; user-
    // audience ones don't and land in the personal scope.
    const scope = message.workspaceId
      ? Scope.workspace(message.workspaceId)
      : Scope.personal()
    pool.applyUpdate(scope, {
      kind: 'merge',
      objects: message.action === 'update' ? message.data?.objects : undefined,
      deleted: message.action === 'delete' ? message.data?.deleted : undefined,
    })
  }

  function sendSwitchWorkspace(workspaceId: string): void {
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
    sendWorkspaceSyncRequest(workspaceId)
  }

  function send(data: object): void {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(data))
    }
  }

  function sendPingWithWatchdog(): void {
    pingSentAt = Date.now()
    send({ type: 'ping' })
    if (pongTimeout !== null) clearTimeout(pongTimeout)
    pongTimeout = setTimeout(() => {
      console.warn(
        '[WebSocket] Pong timeout — connection looks half-open, reconnecting'
      )
      pongTimeout = null
      reconnect()
    }, PONG_TIMEOUT_MS)
  }

  function cleanup(): void {
    if (pingInterval) {
      clearInterval(pingInterval)
      pingInterval = null
    }
    if (pongTimeout !== null) {
      clearTimeout(pongTimeout)
      pongTimeout = null
    }

    socket = null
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

    reconnectTimeout = setTimeout(async () => {
      // Don't reconnect if logged out — dynamic import avoids circular deps
      const { useAuthStore } = await import('./auth')
      const authStore = useAuthStore()
      if (!authStore.isAuthenticated) return

      connect()
    }, delay)
  }

  function reconnect(): void {
    // Cancel any pending reconnect
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout)
      reconnectTimeout = null
    }

    // Clean up ping interval and pong watchdog
    if (pingInterval) {
      clearInterval(pingInterval)
      pingInterval = null
    }
    if (pongTimeout !== null) {
      clearTimeout(pongTimeout)
      pongTimeout = null
    }

    // Close existing socket without triggering scheduleReconnect
    if (socket) {
      socket.onclose = null
      socket.close()
      socket = null
    }

    state.value = 'disconnected'
    reconnectAttempts = 0

    connect()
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
      socket.onclose = null
      socket.close()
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
      void flushSyncReports(clientId ?? undefined)
    }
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
  // reconnect now. A 'connecting' attempt is left alone: forcing a second
  // connect mid-ticket-fetch would race two sockets.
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

    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout)
      reconnectTimeout = null
    }

    if (pingInterval) {
      clearInterval(pingInterval)
      pingInterval = null
    }
    if (pongTimeout !== null) {
      clearTimeout(pongTimeout)
      pongTimeout = null
    }

    if (socket) {
      socket.onclose = null // Prevent reconnect
      socket.close()
      socket = null
    }

    workspaceIds.value = []
    state.value = 'disconnected'
    hasSynced.value = false
    hasCachedData.value = false
    connectionFailed.value = false
  }

  function $reset(): void {
    disconnect()
    syncTimestamps.clear()
    fullSyncTimestamps.clear()
    cursors.clear()
    syncProblems.value = []
    changedBy.value = {}
    incomplete.value = {}
    loadedScopes.value = []
    lostWorkspaceIds.clear()
    userId = null
    currentUserId.value = null
    clientId = null
    lastVisibilityPullAt = 0
    lastVerifyAt = 0
  }

  return {
    state,
    workspaceIds,
    isConnected,
    isReconnecting,
    hasSynced,
    hasCachedData,
    connectionFailed,
    gitSha,
    connect,
    reconnect,
    disconnect,
    sendSwitchWorkspace,
    getSyncedAt,
    restoreSyncTimestamp,
    getFullSyncedAt,
    restoreFullSyncTimestamp,
    syncProblems,
    possiblyStale,
    lastContactAt,
    roundTripMs,
    changedBy,
    userId: computed(() => currentUserId.value),
    getCursor,
    cursorEntries,
    restoreCursor,
    serverScopeOf,
    setClientId,
    follows,
    pullScope: (scope: string) => pull(scope),
    verifyWorkspace,
    rebuildFromServer,
    isComplete,
    $reset,
  }
})
