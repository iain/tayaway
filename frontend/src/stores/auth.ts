import { computed, onScopeDispose, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { useCommandQueueStore } from './commandQueue'
import { useObjectPoolStore } from './objectPool'
import { useNotificationsStore } from './notifications'
import { useWebSocketStore } from './websocket'
import { useWorkspaceStore } from './workspace'
import {
  memberFields,
  profilePath,
  withAcceptedProfiles,
  withProfileChanges,
  type AcceptedProfile,
  type ProfileFields,
} from './profileChanges'
import { useMutation, type CommandEnqueuer } from '@/composables/useMutation'

import { teardownSession, untilTornDown } from '@/api/teardownSession'
import {
  deleteQueueOf,
  finishClearing,
  leavePreviousAccount,
} from '@/api/accountSwitch'
import {
  AnsweredElsewhereError,
  isFromElsewhere,
  isNetworkError,
  statusOf,
  wasAnsweredElsewhere,
} from '@/api/networkError'
import { waitBetweenAttempts, type AttemptWait } from '@/api/connectionWait'
import { poolPersistence } from '@/api/poolPersistence'
import { restartAtHome, restartPage } from '@/api/restartPage'
import { storageClosed } from '@/api/storageClosed'
import {
  countSignIn,
  watchForSessionChange,
  watchForSignIn,
} from '@/api/signIns'
import { onProfileChangeAccepted } from '@/api/syncEvents'
import { handleUpdateRequired } from '@/api/updateRequired'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { startRegistration, startAuthentication } from '@simplewebauthn/browser'
import type {
  AuthUser,
  LoginLinkResponse,
  VerifyResponse,
  MeResponse,
  LogoutResponse,
  EmailChangeRequestResponse,
  EmailChangeVerifyResponse,
  Passkey,
  PasskeysListResponse,
  PasskeyRegistrationBeginResponse,
  PasskeyAuthenticationBeginResponse,
  PasskeyRegistrationResponse,
  PasskeyDeleteResponse,
} from '@/types'
import type { PoolApiResponse } from '@/types/pool'
import { BEING_CLEARED } from '@/api/storageNames'
import { claimStorage, storageIsKept, storageOwner } from '@/api/storageOwner'
import { isNewer } from '@/utils/timestamps'

const AUTH_USER_KEY = 'tayaway_auth_user'
const AUTH_USER_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

// What /api/auth/me said: unknown is an outdated client, a bug, or a session
// that ended meanwhile, which asking again won't change. Intercepted is an
// answer from something in between, such as a captive portal.
type MeAnswer =
  | { kind: 'user'; user: AuthUser }
  | {
      kind:
        | 'signed-in-since'
        | 'signed-out'
        | 'unreachable'
        | 'intercepted'
        | 'unknown'
    }
const FIRST_ANSWER_LIMIT_MS = 5_000
const LONGEST_ANSWER_LIMIT_MS = 30_000
const FIRST_RETRY_MS = 1_000
const LONGEST_RETRY_MS = 30_000
// A wedged IndexedDB must not keep the page from ever showing
const LEAVE_ACCOUNT_LIMIT_MS = 5_000
// Longer: cutting off a slow clean-up also loses its report of what it
// discarded (SYNC-G-103)
const SIGN_IN_CLEAR_LIMIT_MS = 15_000

function cacheUser(u: AuthUser): void {
  // Omit iban + iban_holder_name before caching — sensitive payment data
  // should not persist in localStorage.
  const entry = {
    user: {
      id: u.id,
      email: u.email,
      name: u.name,
      phoneNumber: u.phoneNumber,
      birthday: u.birthday,
      locationName: u.locationName,
      latitude: u.latitude,
      longitude: u.longitude,
      timezone: u.timezone,
    },
    cachedAt: Date.now(),
  }
  if (storageOwner() === u.id) {
    localStorage.setItem(AUTH_USER_KEY, JSON.stringify(entry))
  }
}

function getCachedUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(AUTH_USER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    // Support legacy format (no cachedAt) — treat as expired so stale sessions
    // are cleared on the next online boot
    const cachedAt =
      typeof parsed.cachedAt === 'number' ? parsed.cachedAt : null
    if (cachedAt === null || Date.now() - cachedAt > AUTH_USER_TTL_MS) {
      localStorage.removeItem(AUTH_USER_KEY)
      return null
    }
    return parsed.user as AuthUser
  } catch {
    return null
  }
}

function clearCachedUser(): void {
  localStorage.removeItem(AUTH_USER_KEY)
}

function mapMeResponseToAuthUser(data: MeResponse): AuthUser {
  return {
    id: data.user_id,
    email: data.email,
    name: data.name,
    phoneNumber: data.phoneNumber ?? null,
    birthday: data.birthday ?? null,
    locationName: data.locationName ?? null,
    latitude: data.latitude ?? null,
    longitude: data.longitude ?? null,
    iban: data.iban ?? null,
    ibanHolderName: data.ibanHolderName ?? null,
    timezone: data.timezone ?? null,
  }
}

export interface LogoutOptions {
  discardUnsent?: boolean
}

export class SignOutFailedError extends Error {
  constructor() {
    super("Couldn't reach the server to sign out")
    this.name = 'SignOutFailedError'
  }
}

export class StorageClosedError extends Error {
  constructor() {
    super('The storage of this device is closed')
    this.name = 'StorageClosedError'
  }
}

// What a user stored can't be deleted without it, so they can't sign out
// (SYNC-G-106)
function requireOpenStorage(): void {
  if (storageClosed.value) {
    throw new StorageClosedError()
  }
}

function sessionAlreadyGone(error: unknown): boolean {
  return statusOf(error) === 401
}

export class UnsentChangesError extends Error {
  readonly count: number

  constructor(count: number) {
    super(`${count} unsent changes`)
    this.name = 'UnsentChangesError'
    this.count = count
  }
}

export const useAuthStore = defineStore('auth', () => {
  // The user as the server last described them
  const account = ref<AuthUser | null>(null)
  // With the changes to it that are still in the queue, so that one the server
  // refuses is gone from here as well
  const user = computed(() => {
    if (account.value) {
      const waiting = useCommandQueueStore().pendingList
      return withProfileChanges(account.value, waiting)
    } else {
      return null
    }
  })
  // The commands queued when a sign-out's answer was lost, which the user
  // had agreed to lose with it
  let lostSignOut: Set<string> | null = null
  // Likewise when they agreed to lose a queue that can't be read
  let lostLeaving = false
  // Every profile change the server accepted since the page loaded
  const acceptedChanges: AcceptedProfile[] = []
  // Those that couldn't be compared with the user's member, as it wasn't here
  let notCompared: AcceptedProfile[] = []
  const stopListening = onProfileChangeAccepted((change) => {
    acceptedChanges.push(change)
    if (account.value) {
      account.value = withAcceptedProfiles(account.value, [change])
    }
    // The answer to a repeat is the first one, and another device can have
    // changed the same since. Before caching, which can fail.
    if (change.mayBeOutdated && change.userId === currentUserId.value) {
      void refreshDetails()
    } else if (memberChangedAt.value) {
      if (anyOutdated([change], memberChangedAt.value)) {
        void refreshDetails()
      }
    } else {
      notCompared.push(change)
    }
    // Another tab can have cached more recent values of the other fields
    const cached = getCachedUser() ?? account.value
    if (cached?.id === change.userId) {
      cacheUser(withAcceptedProfiles(cached, [change]))
    }
  })
  onScopeDispose(stopListening)

  // For asking the server who the user is: its answer can be from before a
  // change it accepted meanwhile
  function watchForAcceptedChanges(): (answered: AuthUser) => AuthUser {
    const countBefore = acceptedChanges.length
    return (answered) =>
      withAcceptedProfiles(answered, acceptedChanges.slice(countBefore))
  }

  const loading = ref(false)
  const initialized = ref(false)
  let startedBefore = false
  let startFailed = false
  // Someone signed in outside this page after it started signed out. Only
  // loading the page again signs it in too, so the router does that.
  const signedInElsewhere = ref(false)
  // The server refused the session of a user who didn't sign out
  const sessionExpired = ref(false)

  // The user's details aren't synced themselves, but any change to them also
  // changes their member, wherever it was made
  const memberChangedAt = computed(() => {
    if (account.value) {
      const userId = account.value.id
      const member = useObjectPoolStore().findBy('member', 'userId', userId)
      return member?.updatedAt
    } else {
      return undefined
    }
  })

  function anyOutdated(changes: AcceptedProfile[], changedAt: string): boolean {
    return changes.some(
      (change) =>
        change.userId === currentUserId.value &&
        change.memberChangedAt &&
        isNewer(changedAt, change.memberChangedAt)
    )
  }

  // Per user, as the member leaves the pool with its workspace
  const newestSeen = new Map<string, string>()

  watch(memberChangedAt, (changedAt) => {
    if (changedAt && currentUserId.value) {
      const seen = newestSeen.get(currentUserId.value)
      const changed = seen !== undefined && isNewer(changedAt, seen)
      if (changed || !seen) {
        newestSeen.set(currentUserId.value, changedAt)
      }
      if (changed || anyOutdated(notCompared, changedAt)) {
        void refreshDetails()
      }
      notCompared = []
    }
  })

  const isAuthenticated = computed(() => account.value !== null)

  const currentUserId = computed(() => account.value?.id ?? null)

  let timesAsked = 0
  let latest: { asked: number; user: () => AuthUser } | null = null

  /**
   * Asks /api/auth/me whose session the browser has. Changes nothing here:
   * that's up to the caller.
   */
  async function fetchMe(limitMs = FIRST_ANSWER_LIMIT_MS): Promise<MeAnswer> {
    const signedInSince = watchForSignIn()
    const sessionChangedSince = watchForSessionChange()
    const withAccepted = watchForAcceptedChanges()
    timesAsked++
    const asked = timesAsked
    try {
      const response = await requestMe(limitMs)
      if (response === null) {
        // Expected when offline or on slow connections
        return { kind: 'unreachable' }
      } else if (response.status === 200) {
        const data = response.body as MeResponse
        if (signedInSince()) {
          // Whoever signed in since is the current user, not this one
          return { kind: 'signed-in-since' }
        } else if (sessionChangedSince()) {
          return { kind: 'unknown' }
        } else {
          const answered = mapMeResponseToAuthUser(data)
          // Answers can arrive in another order than they were asked for
          if (!latest || asked > latest.asked) {
            latest = { asked, user: () => withAccepted(answered) }
          }
          return { kind: 'user', user: latest.user() }
        }
      } else if (response.status === 401 || response.status === 403) {
        if (signedInSince()) {
          return { kind: 'signed-in-since' }
        } else if (sessionChangedSince()) {
          return { kind: 'unknown' }
        } else {
          return { kind: 'signed-out' }
        }
      } else if (response.status === 426) {
        // Outdated client — the update-required flow takes over. The session
        // is stale, not invalid: keep it, the forced update reloads shortly.
        void handleUpdateRequired()
        return { kind: 'unknown' }
      } else {
        // Server unavailable (5xx)
        return { kind: 'unreachable' }
      }
    } catch (e) {
      if (isFromElsewhere(e)) {
        return { kind: 'intercepted' }
      } else {
        // A programming bug, logged so it doesn't disappear unnoticed
        console.error('[auth] initialize() caught unexpected error:', e)
        return { kind: 'unknown' }
      }
    }
  }

  // Null without an answer
  async function requestMe(
    limitMs: number
  ): Promise<{ status: number; body?: unknown } | null> {
    try {
      const response = await fetch('/api/auth/me', {
        signal: AbortSignal.timeout(limitMs),
        // This probe deliberately bypasses rawApi (custom timeout, tri-state
        // result), so it must carry the protocol version header itself.
        headers: { 'X-Client-Version': String(PROTOCOL_VERSION) },
      })
      if (wasAnsweredElsewhere(response)) {
        throw new AnsweredElsewhereError()
      } else if (response.status === 200) {
        return { status: 200, body: await response.json() }
      } else {
        return { status: response.status }
      }
    } catch (e) {
      if (isNetworkError(e) && !isFromElsewhere(e)) {
        return null
      } else {
        throw e
      }
    }
  }

  // Asks /me again, backing off, for as long as the server can't be reached or
  // another tab changes the account before the answer, which is then outdated.
  // Each time it waits longer for the answer, or a slow connection would never
  // get one.
  async function askUntilAnswered(): Promise<MeAnswer> {
    const attempts = waitBetweenAttempts()
    try {
      return await askAgainAfter(attempts.wait)
    } finally {
      attempts.stop()
    }
  }

  async function askAgainAfter(wait: AttemptWait['wait']): Promise<MeAnswer> {
    let delayMs = FIRST_RETRY_MS
    let limitMs = FIRST_ANSWER_LIMIT_MS
    let ownerWhenAsked = storageOwner()
    let answer = await fetchMe(limitMs)
    while (
      answer.kind === 'unreachable' ||
      answer.kind === 'intercepted' ||
      (answer.kind === 'user' && storageOwner() !== ownerWhenAsked)
    ) {
      const connectionIsBack = await wait(delayMs)
      if (connectionIsBack) {
        delayMs = FIRST_RETRY_MS
      } else {
        delayMs = Math.min(delayMs * 2, LONGEST_RETRY_MS)
      }
      limitMs = Math.min(limitMs * 2, LONGEST_ANSWER_LIMIT_MS)
      ownerWhenAsked = storageOwner()
      answer = await fetchMe(limitMs)
    }
    return answer
  }

  let refreshing = false
  let detailsOutdated = false

  // Only for the user's details: whatever ended a session says so itself, and
  // a page that is signing out or changing the email address expects it
  async function refreshDetails(): Promise<void> {
    detailsOutdated = true
    if (!refreshing) {
      refreshing = true
      while (detailsOutdated) {
        detailsOutdated = false
        await adoptDetails()
      }
      refreshing = false
    }
  }

  async function adoptDetails(): Promise<void> {
    try {
      const answer = await askUntilAnswered()
      if (answer.kind === 'user' && answer.user.id === currentUserId.value) {
        await adopt(answer.user)
      }
    } catch (e) {
      console.error("[auth] Couldn't refresh the user's details:", e)
    }
  }

  // Callers at the same time (the app and the router) share one start
  let starting: Promise<void> | null = null

  async function initialize(): Promise<void> {
    // If already initialized with a valid user, skip
    if (initialized.value && account.value) return

    if (!starting) {
      starting = start().finally(() => {
        starting = null
      })
    }
    return starting
  }

  async function start(): Promise<void> {
    if (startFailed) {
      // Loading the page again would only fail again
      initialized.value = true
    } else if (startedBefore) {
      await lookForSignIn()
    } else {
      startedBefore = true
      await startPage()
    }
  }

  async function lookForSignIn(): Promise<void> {
    try {
      if (getCachedUser()) {
        signedInElsewhere.value = true
      } else {
        const answer = await askUntilAnswered()
        signedInElsewhere.value = answer.kind === 'user'
        sessionExpired.value = answer.kind === 'signed-out' && storageIsKept()
      }
    } finally {
      initialized.value = true
    }
  }

  async function adopt(found: AuthUser): Promise<void> {
    const showsAnother = account.value !== null && account.value.id !== found.id
    const lostStorage = account.value !== null && storageOwner() !== found.id
    if (showsAnother || lostStorage) {
      // The page shows someone else than the browser's tabs now belong to. A
      // start without a cached user leaves their account before anything is
      // loaded.
      clearCachedUser()
      await restartPage()
    } else {
      if (!account.value) {
        await leaveLastAccount(found.id)
        countSignIn()
        claimStorage(found.id)
      }
      account.value = found
      cacheUser(found)
    }
  }

  // Goes on after the start gave up on it, so signing in waits for it
  let leavingLastAccount: Promise<void> = Promise.resolve()

  async function leaveLastAccount(userId: string): Promise<void> {
    await leaveKeepingLink(() => leavePreviousAccount(storageOwner(), userId))
  }

  async function leaveKeepingLink(leave: () => Promise<void>): Promise<void> {
    // The link this page was opened with is for whoever signs in
    const linkedWorkspaceId = useWorkspaceStore().linkedWorkspaceId
    const leaving = leave()
    leavingLastAccount = leaving.catch(() => {})
    await Promise.race([
      leaving,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timed out')), LEAVE_ACCOUNT_LIMIT_MS)
      ),
    ])
    if (linkedWorkspaceId) {
      await useWorkspaceStore().openFromLink(linkedWorkspaceId)
    }
  }

  // The session ended while the app was closed, so nothing cleared what it
  // stored (SYNC-G-106). Failing to doesn't keep the login page from showing:
  // the next start tries again.
  async function leaveExpiredSession(): Promise<void> {
    if (getCachedUser()) {
      // Another tab signed them in since the server was asked
      signedInElsewhere.value = true
    } else if (storageIsKept()) {
      sessionExpired.value = true
      try {
        await leaveKeepingLink(() => teardownSession({ keepQueue: true }))
      } catch (e) {
        console.error("[auth] Failed to clear an ended session's data:", e)
      }
    } else if (storageOwner() === BEING_CLEARED) {
      try {
        await leaveKeepingLink(finishClearing)
      } catch (e) {
        console.error('[auth] Failed to finish signing out:', e)
      }
    }
  }

  async function startPage(): Promise<void> {
    const cached = getCachedUser()

    if (cached) {
      // Render immediately from cache — don't block navigation on the network.
      account.value = cached
      initialized.value = true

      // Validate the session in the background. If 401/403, redirect to login.
      checkSession()
      return
    }

    // No cache — block until the server answers so we know whether to render
    // protected content or redirect to login. A lost answer decides nothing.
    try {
      loading.value = true
      const answer = await askUntilAnswered()

      if (answer.kind === 'user') {
        // The WebSocket connects after cache hydration (startSync), since
        // it pulls from the restored cursors.
        await adopt(answer.user)
      } else if (answer.kind === 'signed-in-since') {
        // Signing in already set the user
      } else if (answer.kind === 'signed-out') {
        // Session truly invalid — clear cache and require re-login
        await leaveExpiredSession()
      } else {
        account.value = null
      }
    } catch (e) {
      console.error('[auth] Failed to leave the previous account:', e)
      startFailed = true
      useNotificationsStore().showError(
        "Couldn't remove the data of the account previously signed in on this device. Reload the page to try again."
      )
    } finally {
      loading.value = false
      initialized.value = true
    }
  }

  /**
   * Re-validate the cached session against /api/auth/me in the background.
   * Called after a cache-hit in initialize() so the UI renders immediately
   * while we confirm the session is still live, and by the socket when the
   * session turns out to be another user's. The WebSocket connects
   * after cache hydration (startSync); the server rejects the ticket there
   * if the session is invalid.
   *
   * - 200: refresh user data
   * - 401/403: clear state and redirect to /login
   * - Network error / 5xx: keep the cached state, and keep asking for the
   *   details that aren't cached
   */
  function checkSession(): void {
    const signedInSince = watchForSignIn()
    fetchMe()
      .then(async (answer) => {
        await signingIn?.catch(() => {})
        if (signedInSince() || !account.value) {
          // The answer is about whoever was here before
        } else if (answer.kind === 'user') {
          await adopt(answer.user)
        } else if (answer.kind === 'signed-out') {
          // Session expired — full cleanup and redirect to login
          const { handleSessionExpired } = await import('@/api/sessionExpired')
          await handleSessionExpired({ confirmed: true })
        } else if (
          answer.kind === 'unreachable' ||
          answer.kind === 'intercepted'
        ) {
          // Keep the cached state, which lacks the IBAN, and stay connected
          await refreshDetails()
        }
      })
      .catch((e: unknown) => {
        // Unexpected error in the background validator — log but don't crash
        console.error('[auth] checkSession() caught unexpected error:', e)
      })
  }

  /**
   * Whether the current user's session really ended. A refusal can be about an
   * earlier one: a request answered late, or a socket opened before signing in
   * again. When the browser now has another user's, the page starts again.
   */
  async function sessionHasEnded(): Promise<boolean> {
    const signedInSince = watchForSignIn()
    await signingIn?.catch(() => {})
    if (signedInSince()) {
      return false
    }

    const answer = await fetchMe()
    if (!account.value) {
      return true
    } else if (signingIn) {
      // Its cookie may be newer than the answer
      return sessionHasEnded()
    } else if (answer.kind === 'user') {
      await adopt(answer.user)
      return false
    } else {
      // Without an answer the refusal is all there is to go by
      return answer.kind === 'signed-out' || answer.kind === 'unreachable'
    }
  }

  async function requestLoginLink(email: string): Promise<LoginLinkResponse> {
    const response = await rawApi.post<LoginLinkResponse>('/auth/login-link', {
      email,
    })
    return response.data
  }

  async function clearedInTime(): Promise<boolean> {
    return Promise.race([
      Promise.all([leavingLastAccount, untilTornDown()]).then(() => true),
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(false), SIGN_IN_CLEAR_LIMIT_MS)
      ),
    ])
  }

  // The cookie is the new session's before the page knows its user
  let signingIn: Promise<AuthUser> | null = null

  async function completeLogin(options?: {
    silent?: boolean
  }): Promise<AuthUser> {
    signingIn = adoptNewSession(options)
    try {
      return await signingIn
    } finally {
      signingIn = null
    }
  }

  async function adoptNewSession(options?: {
    silent?: boolean
  }): Promise<AuthUser> {
    const withAccepted = watchForAcceptedChanges()
    const meResponse = await rawApi.get<MeResponse>('/auth/me', options)
    const answered = mapMeResponseToAuthUser(meResponse.data)

    if (!(await clearedInTime())) {
      // Going on would let it clear the new session's data later. The browser
      // has that session already, so a fresh start signs in. Not where the
      // page is: that can be a login link, which is used up.
      await restartAtHome()
      throw new Error("Couldn't clear the previous session in time")
    }
    const previousUserId = account.value?.id ?? storageOwner()
    if (account.value && account.value.id !== answered.id) {
      // Or accountWatch.ts could take this for another tab's sign-in and
      // start the page again halfway
      forgetUser()
    }
    await leavePreviousAccount(previousUserId, answered.id)

    // Not before the previous account's queue is gone: a change of theirs
    // refused after this is sent again (SYNC-G-106)
    countSignIn()
    startFailed = false
    const verifiedUser = withAccepted(answered)
    account.value = verifiedUser
    claimStorage(verifiedUser.id)
    cacheUser(verifiedUser)

    // No-op when already persisting. Covers the cold login (App.vue's boot
    // path only starts persistence when a session exists at page load) and
    // the restart after a user-switch teardown.
    poolPersistence.startPersisting()

    // Reads the queue back from IndexedDB: an expired session keeps it for
    // this user's next sign-in, possibly across a reload. Before connecting,
    // so that the first pull carries its client ID.
    const sessionChangedSince = watchForSessionChange()
    try {
      await useCommandQueueStore().initialize()
    } finally {
      if (!sessionChangedSince()) {
        void useWebSocketStore().connect()
      }
    }

    return verifiedUser
  }

  // A login link works once, so when what follows fails, only that is tried
  // again
  let acceptedToken: string | null = null

  async function verifyToken(token: string): Promise<AuthUser> {
    if (token !== acceptedToken) {
      await rawApi.post<VerifyResponse>(
        '/auth/verify',
        { token },
        { silent: true }
      )
      acceptedToken = token
    }
    return completeLogin({ silent: true })
  }

  // Both at once: a cached user without a current one is taken for someone
  // who signed in elsewhere
  function forgetUser(): void {
    account.value = null
    clearCachedUser()
  }

  // Signing out deletes the queue, so it first tries to send it; whatever
  // is left needs the user's say-so (SYNC-G-106).
  async function logout(options: LogoutOptions = {}): Promise<void> {
    requireOpenStorage()
    if (!options.discardUnsent) {
      const commandQueue = useCommandQueueStore()
      await commandQueue.sendEverythingNow()
      // It can close while the queue is sent
      requireOpenStorage()
      // The reports of refused changes are deleted too
      const unsent =
        (await commandQueue.storedCount()) +
        (await commandQueue.storedRejectionCount())
      if (unsent > 0) {
        throw new UnsentChangesError(unsent)
      }
    }

    // The session cookie is out of the app's reach, so only the server can
    // end the session. Until it has, the user stays signed in with
    // everything kept, or the next start would sign them straight back in.
    const commandQueue = useCommandQueueStore()
    const syncClientId = await commandQueue.clientId()
    requireOpenStorage()
    const signedInSince = watchForSignIn()
    try {
      await endSessionAtServer(syncClientId)
    } catch (e) {
      // What the queue holds after signing in again wasn't agreed to
      if (!signedInSince()) {
        lostSignOut = new Set(await commandQueue.storedCommandIds())
      }
      throw e
    }
    lostSignOut = null
    forgetUser()
    try {
      await teardownSession()
    } catch (e) {
      // The storage closed meanwhile. A new start opens it and clears it.
      console.error('[auth] Failed to clear the storage:', e)
      await restartAtHome()
    }
  }

  async function endSessionAtServer(syncClientId?: string): Promise<void> {
    try {
      await rawApi.post<LogoutResponse>('/auth/logout', undefined, {
        syncClientId,
      })
    } catch (e) {
      if (!sessionAlreadyGone(e)) {
        throw new SignOutFailedError()
      }
    }
  }

  // For a queue that can't be opened, once the user agreed to lose what is in
  // it (SYNC-G-106). When the storage is someone else's by now, who signed in
  // from another tab, starting again is all there is to do.
  async function leaveWithoutQueue(): Promise<void> {
    const owner = storageOwner()
    if (account.value) {
      if (owner === account.value.id) {
        lostLeaving = true
        await endSessionAtServer()
        await deleteUnreadableQueue(owner)
      }
    } else if (!getCachedUser()) {
      await deleteUnreadableQueue(owner)
    }
    await restartAtHome()
  }

  async function deleteUnreadableQueue(owner: string | null): Promise<void> {
    lostLeaving = false
    forgetUser()
    try {
      await deleteQueueOf(owner)
    } catch (e) {
      console.error('[auth] Failed to delete the queue:', e)
    }
  }

  // The server may have ended the session even though its answer to a
  // sign-out was lost. When it then refuses the session, the sign-out
  // finishes, unless the queue holds a change the user made since: those
  // are kept for the session expiry to report (SYNC-G-103).
  async function finishLostSignOut(): Promise<boolean> {
    if (lostLeaving) {
      await deleteUnreadableQueue(account.value?.id ?? null)
      return true
    }
    const agreed = lostSignOut
    lostSignOut = null
    if (!agreed) return false

    const stored = await useCommandQueueStore().storedCommandIds()
    if (stored.every((id) => agreed.has(id))) {
      forgetUser()
      await teardownSession()
      return true
    } else {
      return false
    }
  }

  // `seen` holds the values the user had in front of them, when those can have
  // changed since
  async function updateProfile(
    fields: ProfileFields,
    seen?: ProfileFields
  ): Promise<void> {
    if (!account.value) return
    const path = profilePath(account.value.id)
    const member = useObjectPoolStore().findBy(
      'member',
      'userId',
      account.value.id
    )
    const { mutate, update } = useMutation()
    const send = (commandQueue: CommandEnqueuer) =>
      commandQueue.enqueue<PoolApiResponse>('PUT', path, fields)

    if (member) {
      await update(
        'Failed to update profile',
        'member',
        member.id,
        memberFields(fields),
        send,
        { seen: seen && memberFields(seen) }
      )
    } else {
      await mutate('Failed to update profile', send)
    }
  }

  async function updateName(name: string): Promise<void> {
    return updateProfile({ name })
  }

  async function requestEmailChange(email: string): Promise<string> {
    const response = await rawApi.post<EmailChangeRequestResponse>(
      '/users/email-change/request',
      { email }
    )
    return response.data.message
  }

  // Never throws: what ended the session succeeded, whether or not this
  // device can clean up after it
  async function leaveEndedSession(): Promise<void> {
    try {
      if (!(await finishLostSignOut())) {
        forgetUser()
        await teardownSession({ keepQueue: true })
      }
    } catch (e) {
      console.error('[auth] Failed to clean up an ended session:', e)
    }
  }

  async function verifyEmailChange(token: string): Promise<string> {
    const response = await rawApi.post<EmailChangeVerifyResponse>(
      '/users/email-change/verify',
      { token },
      // The page says what went wrong
      { silent: true }
    )

    // The change ends all sessions of its account, which may be another one
    // than is signed in here
    if (account.value) {
      const sessionChangedSince = watchForSessionChange()
      const withAccepted = watchForAcceptedChanges()
      try {
        const meResponse = await rawApi.get<MeResponse>('/auth/me', {
          silent: true,
        })
        const answered = withAccepted(mapMeResponseToAuthUser(meResponse.data))
        // Someone else's when they signed in from another tab. This page
        // starts again as them, see accountWatch.ts.
        if (!sessionChangedSince() && answered.id === account.value.id) {
          account.value = answered
          cacheUser(answered)
        }
      } catch (e) {
        if (sessionAlreadyGone(e) && !sessionChangedSince()) {
          await leaveEndedSession()
        }
      }
    }

    return response.data.message
  }

  // --- Passkey methods ---

  async function listPasskeys(): Promise<Passkey[]> {
    const { data } = await rawApi.get<PasskeysListResponse>('/auth/passkeys')
    return data.passkeys
  }

  async function registerPasskey(name?: string): Promise<Passkey> {
    const { data: beginData } =
      await rawApi.post<PasskeyRegistrationBeginResponse>(
        '/auth/passkeys/register/begin'
      )

    const credential = await startRegistration({
      optionsJSON: beginData.options,
    })

    const { data } = await rawApi.post<PasskeyRegistrationResponse>(
      '/auth/passkeys/register/complete',
      {
        challengeToken: beginData.challengeToken,
        credential: credential,
        name,
      }
    )

    return data.passkey
  }

  async function authenticateWithPasskey(options?: {
    mediation?: CredentialMediationRequirement
    signal?: AbortSignal
  }): Promise<AuthUser> {
    const { data: beginData } =
      await rawApi.post<PasskeyAuthenticationBeginResponse>(
        '/auth/passkeys/authenticate/begin',
        undefined,
        { silent: true, signal: options?.signal }
      )

    const credential = await startAuthentication({
      optionsJSON: beginData.options,
      useBrowserAutofill: options?.mediation === 'conditional',
    })

    // If aborted between begin and complete, bail out
    options?.signal?.throwIfAborted()

    await rawApi.post(
      '/auth/passkeys/authenticate/complete',
      {
        challengeToken: beginData.challengeToken,
        credential: credential,
      },
      { silent: true }
    )

    // Session cookie is now set — complete the login flow
    return completeLogin()
  }

  async function renamePasskey(id: string, name: string): Promise<Passkey> {
    const { data } = await rawApi.put<{ passkey: Passkey }>(
      `/auth/passkeys/${id}`,
      { name }
    )
    return data.passkey
  }

  // The caller tells the user when it fails
  async function deletePasskey(id: string): Promise<void> {
    await rawApi.delete<PasskeyDeleteResponse>(`/auth/passkeys/${id}`, {
      silent: true,
    })
  }

  function $reset() {
    forgetUser()
    loading.value = false
    initialized.value = false
  }

  return {
    account,
    user,
    finishLostSignOut,
    leaveWithoutQueue,
    loading,
    initialized,
    signedInElsewhere,
    sessionExpired,
    isAuthenticated,
    currentUserId,
    initialize,
    checkSession,
    sessionHasEnded,
    requestLoginLink,
    verifyToken,
    logout,
    updateProfile,
    updateName,
    requestEmailChange,
    verifyEmailChange,
    listPasskeys,
    registerPasskey,
    authenticateWithPasskey,
    renamePasskey,
    deletePasskey,
    $reset,
  }
})
