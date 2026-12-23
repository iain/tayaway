import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { rawApi } from '@/api/client'
import { useCommandQueueStore } from './commandQueue'
import { useObjectPoolStore } from './objectPool'
import { useNotificationsStore } from './notifications'
import { useWebSocketStore } from './websocket'
import { useWorkspaceStore } from './workspace'
import { useMutation, type CommandEnqueuer } from '@/composables/useMutation'

import { teardownSession, untilTornDown } from '@/api/teardownSession'
import { leavePreviousAccount } from '@/api/accountSwitch'
import { isNetworkError } from '@/api/networkError'
import { poolPersistence } from '@/api/poolPersistence'
import { reloadAt } from '@/api/autoUpdate'
import { restartPage } from '@/api/restartPage'
import {
  countSignIn,
  watchForSessionChange,
  watchForSignIn,
} from '@/api/signIns'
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
import { BEING_CLEARED, STORAGE_NAMES } from '@/api/storageNames'

/** Mask an IBAN for display: "NL02 •••• •••• 5678" */
function maskIban(iban: string): string {
  if (iban.length <= 8) return iban
  const middle = Math.floor((iban.length - 8) / 4)
  return `${iban.slice(0, 4)} ${'•••• '.repeat(middle)}${iban.slice(-4)}`
}

const AUTH_USER_KEY = 'tayaway_auth_user'
const AUTH_USER_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

// What /api/auth/me said: unknown is an outdated client, a bug, or a session
// that ended meanwhile, which asking again won't change
type MeAnswer =
  | { kind: 'user'; user: AuthUser }
  | { kind: 'signed-in-since' | 'signed-out' | 'unreachable' | 'unknown' }
const FIRST_ANSWER_LIMIT_MS = 5_000
const LONGEST_ANSWER_LIMIT_MS = 30_000
const FIRST_RETRY_MS = 1_000
const LONGEST_RETRY_MS = 30_000
// A wedged IndexedDB must not keep the page from ever showing
const LEAVE_ACCOUNT_LIMIT_MS = 5_000
// Longer: cutting off a slow clean-up also loses its report of what it
// discarded (SYNC-G-103)
const SIGN_IN_CLEAR_LIMIT_MS = 15_000

// Who the persisted client state (pool cache, cursors, command queue)
// belongs to. Unlike AUTH_USER_KEY this has no TTL: IndexedDB survives the
// auth cache expiring, so the marker must too — it's how completeLogin
// detects that a new login would inherit another user's state. Cleared by
// teardownSession's localStorage.clear() together with the state itself.
const LAST_USER_ID_KEY = STORAGE_NAMES.queueOwnerKey

function storageOwner(): string | null {
  return localStorage.getItem(LAST_USER_ID_KEY)
}

// Signing out leaves the storage nobody's, or being cleared while another tab
// is still at it. An expired session keeps the unsent changes in it.
function storageIsKept(): boolean {
  const owner = storageOwner()
  return owner !== null && owner !== BEING_CLEARED
}

// Only for whoever signs in: writing it for a user another tab signed out or
// replaced would take the storage back from the current one
function claimStorage(u: AuthUser): void {
  localStorage.setItem(LAST_USER_ID_KEY, u.id)
}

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

function sessionAlreadyGone(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    error.status === 401
  )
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
  const user = ref<AuthUser | null>(null)
  // The commands queued when a sign-out's answer was lost, which the user
  // had agreed to lose with it
  let lostSignOut: Set<string> | null = null
  const loading = ref(false)
  const initialized = ref(false)
  let startedBefore = false
  let startFailed = false
  // Someone signed in outside this page after it started signed out. Only
  // loading the page again signs it in too, so the router does that.
  const signedInElsewhere = ref(false)
  // The server refused the session of a user who didn't sign out
  const sessionExpired = ref(false)

  const isAuthenticated = computed(() => user.value !== null)

  const currentUserId = computed(() => user.value?.id ?? null)

  /**
   * Asks /api/auth/me whose session the browser has. Changes nothing here:
   * that's up to the caller.
   */
  async function fetchMe(limitMs = FIRST_ANSWER_LIMIT_MS): Promise<MeAnswer> {
    const signedInSince = watchForSignIn()
    const sessionChangedSince = watchForSessionChange()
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
          return { kind: 'user', user: mapMeResponseToAuthUser(data) }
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
      // A programming bug, logged so it doesn't disappear unnoticed
      console.error('[auth] initialize() caught unexpected error:', e)
      return { kind: 'unknown' }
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
      if (response.status === 200) {
        return { status: 200, body: await response.json() }
      } else {
        return { status: response.status }
      }
    } catch (e) {
      if (isNetworkError(e)) {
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
    let delayMs = FIRST_RETRY_MS
    let limitMs = FIRST_ANSWER_LIMIT_MS
    let ownerWhenAsked = storageOwner()
    let answer = await fetchMe(limitMs)
    while (
      answer.kind === 'unreachable' ||
      (answer.kind === 'user' && storageOwner() !== ownerWhenAsked)
    ) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      delayMs = Math.min(delayMs * 2, LONGEST_RETRY_MS)
      limitMs = Math.min(limitMs * 2, LONGEST_ANSWER_LIMIT_MS)
      ownerWhenAsked = storageOwner()
      answer = await fetchMe(limitMs)
    }
    return answer
  }

  // Callers at the same time (the app and the router) share one start
  let starting: Promise<void> | null = null

  async function initialize(): Promise<void> {
    // If already initialized with a valid user, skip
    if (initialized.value && user.value) return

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
    const showsAnother = user.value !== null && user.value.id !== found.id
    const lostStorage = user.value !== null && storageOwner() !== found.id
    if (showsAnother || lostStorage) {
      // The page shows someone else than the browser's tabs now belong to. A
      // start without a cached user leaves their account before anything is
      // loaded.
      clearCachedUser()
      await restartPage()
    } else {
      if (!user.value) {
        await leaveLastAccount(found.id)
        countSignIn()
        claimStorage(found)
      }
      user.value = found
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
    }
  }

  async function startPage(): Promise<void> {
    const cached = getCachedUser()

    if (cached) {
      // Render immediately from cache — don't block navigation on the network.
      user.value = cached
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
        // The WebSocket connect happens in App.vue after cache hydration —
        // the connect URL's partial-vs-full sync decision needs the restored
        // cursors.
        await adopt(answer.user)
      } else if (answer.kind === 'signed-in-since') {
        // Signing in already set the user
      } else if (answer.kind === 'signed-out') {
        // Session truly invalid — clear cache and require re-login
        await leaveExpiredSession()
      } else {
        user.value = null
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
   * session turns out to be another user's. The WebSocket connect
   * happens in App.vue after cache hydration (the connect URL's
   * partial-vs-full sync decision needs the restored cursors); the server
   * rejects the ticket there if the session is invalid.
   *
   * - 200: refresh user data
   * - 401/403: clear state and redirect to /login
   * - Network error / 5xx: keep the cached state optimistically
   */
  function checkSession(): void {
    const signedInSince = watchForSignIn()
    fetchMe()
      .then(async (answer) => {
        await signingIn?.catch(() => {})
        if (signedInSince() || !user.value) {
          // The answer is about whoever was here before
        } else if (answer.kind === 'user') {
          await adopt(answer.user)
        } else if (answer.kind === 'signed-out') {
          // Session expired — full cleanup and redirect to login
          const { handleSessionExpired } = await import('@/api/sessionExpired')
          await handleSessionExpired({ confirmed: true })
        }
        // Unreachable or unknown: keep the cached state, stay connected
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
    if (!user.value) {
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

  async function completeLogin(): Promise<AuthUser> {
    signingIn = adoptNewSession()
    try {
      return await signingIn
    } finally {
      signingIn = null
    }
  }

  async function adoptNewSession(): Promise<AuthUser> {
    const meResponse = await rawApi.get<MeResponse>('/auth/me')
    const verifiedUser = mapMeResponseToAuthUser(meResponse.data)

    if (!(await clearedInTime())) {
      // Going on would let it clear the new session's data later. The browser
      // has that session already, so a fresh start signs in. Not where the
      // page is: that can be a login link, which is used up.
      poolPersistence.stopPersisting()
      reloadAt('/')
      throw new Error("Couldn't clear the previous session in time")
    }
    const previousUserId = user.value?.id ?? storageOwner()
    if (user.value && user.value.id !== verifiedUser.id) {
      // Or accountWatch.ts could take this for another tab's sign-in and
      // start the page again halfway
      forgetUser()
    }
    await leavePreviousAccount(previousUserId, verifiedUser.id)

    // Not before the previous account's queue is gone: a change of theirs
    // refused after this is sent again (SYNC-G-106)
    countSignIn()
    startFailed = false
    user.value = verifiedUser
    claimStorage(verifiedUser)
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

  async function verifyToken(token: string): Promise<AuthUser> {
    await rawApi.post<VerifyResponse>('/auth/verify', { token })
    return completeLogin()
  }

  // Both at once: a cached user without a current one is taken for someone
  // who signed in elsewhere
  function forgetUser(): void {
    user.value = null
    clearCachedUser()
  }

  // Signing out deletes the queue, so it first tries to send it; whatever
  // is left needs the user's say-so (SYNC-G-106).
  async function logout(options: LogoutOptions = {}): Promise<void> {
    if (!options.discardUnsent) {
      const commandQueue = useCommandQueueStore()
      await commandQueue.sendEverythingNow()
      const unsent = await commandQueue.storedCount()
      if (unsent > 0) {
        throw new UnsentChangesError(unsent)
      }
    }

    // The session cookie is out of the app's reach, so only the server can
    // end the session. Until it has, the user stays signed in with
    // everything kept, or the next start would sign them straight back in.
    const commandQueue = useCommandQueueStore()
    const syncClientId = await commandQueue.clientId()
    const signedInSince = watchForSignIn()
    try {
      await rawApi.post<LogoutResponse>('/auth/logout', undefined, {
        syncClientId,
      })
    } catch (e) {
      if (!sessionAlreadyGone(e)) {
        // What the queue holds after signing in again wasn't agreed to
        if (!signedInSince()) {
          lostSignOut = new Set(await commandQueue.storedCommandIds())
        }
        throw new SignOutFailedError()
      }
    }
    lostSignOut = null
    forgetUser()
    await teardownSession()
  }

  // The server may have ended the session even though its answer to a
  // sign-out was lost. When it then refuses the session, the sign-out
  // finishes, unless the queue holds a change the user made since: those
  // are kept for the session expiry to report (SYNC-G-103).
  async function finishLostSignOut(): Promise<boolean> {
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

  interface ProfileFields {
    name?: string
    phoneNumber?: string | null
    birthday?: string | null
    locationName?: string | null
    latitude?: number | null
    longitude?: number | null
    iban?: string | null
    ibanHolderName?: string | null
    timezone?: string | null
  }

  async function updateProfile(fields: ProfileFields): Promise<void> {
    if (!user.value) return
    const previousUser = { ...user.value }
    const userId = user.value.id
    // Someone else may have signed in by the time the change is answered
    const isStillSignedIn = () => user.value?.id === userId
    const pool = useObjectPoolStore()
    const member = pool.findBy('member', 'userId', userId)
    const { mutate, update } = useMutation()

    // Optimistically update the auth ref. The API treats "" as "clear this
    // field" (and null/undefined as "no change"), but the local state should
    // surface a cleared field as null so display fallbacks like "Not set" fire.
    const blankToNull = (v: string | null | undefined) =>
      v === '' ? null : (v ?? null)
    if (fields.name !== undefined) user.value.name = fields.name
    if (fields.phoneNumber !== undefined)
      user.value.phoneNumber = blankToNull(fields.phoneNumber)
    if (fields.birthday !== undefined)
      user.value.birthday = blankToNull(fields.birthday)
    if (fields.locationName !== undefined)
      user.value.locationName = blankToNull(fields.locationName)
    if (fields.latitude !== undefined) user.value.latitude = fields.latitude
    if (fields.longitude !== undefined) user.value.longitude = fields.longitude
    if (fields.iban !== undefined)
      user.value.iban = fields.iban ? maskIban(fields.iban) : null
    if (fields.ibanHolderName !== undefined)
      user.value.ibanHolderName = blankToNull(fields.ibanHolderName)
    if (fields.timezone !== undefined)
      user.value.timezone = blankToNull(fields.timezone)

    try {
      const apiCall = (commandQueue: CommandEnqueuer) =>
        commandQueue.enqueue<PoolApiResponse>('PUT', `/users/${userId}`, fields)

      // Build optimistic pool changes from provided fields. Same blank → null
      // normalization as above so the pool-driven UI matches the cleared state.
      const poolChanges: Record<string, unknown> = {}
      if (fields.name !== undefined) poolChanges.name = fields.name
      if (fields.phoneNumber !== undefined)
        poolChanges.phoneNumber = blankToNull(fields.phoneNumber)
      if (fields.birthday !== undefined)
        poolChanges.birthday = blankToNull(fields.birthday)
      if (fields.locationName !== undefined)
        poolChanges.locationName = blankToNull(fields.locationName)
      if (fields.latitude !== undefined) poolChanges.latitude = fields.latitude
      if (fields.longitude !== undefined)
        poolChanges.longitude = fields.longitude
      const result = member
        ? await update(
            'Failed to update profile',
            'member',
            member.id,
            poolChanges,
            apiCall
          )
        : await mutate('Failed to update profile', apiCall)

      if (!result.queued && user.value && isStillSignedIn()) {
        const poolMember = member ? pool.get('member', member.id) : null
        if (poolMember) {
          user.value.name = poolMember.name
          user.value.phoneNumber = poolMember.phoneNumber
          user.value.birthday = poolMember.birthday
          user.value.locationName = poolMember.locationName
          user.value.latitude = poolMember.latitude
          user.value.longitude = poolMember.longitude
        }
      }
      if (user.value) cacheUser(user.value)
    } catch (e) {
      // Restore previous state on failure
      if (user.value && isStillSignedIn()) {
        Object.assign(user.value, previousUser)
      }
      throw e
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
    if (user.value) {
      const sessionChangedSince = watchForSessionChange()
      try {
        const meResponse = await rawApi.get<MeResponse>('/auth/me', {
          silent: true,
        })
        const answered = mapMeResponseToAuthUser(meResponse.data)
        // Someone else's when they signed in from another tab. This page
        // starts again as them, see accountWatch.ts.
        if (!sessionChangedSince() && answered.id === user.value.id) {
          user.value = answered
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

  async function deletePasskey(id: string): Promise<void> {
    await rawApi.delete<PasskeyDeleteResponse>(`/auth/passkeys/${id}`)
  }

  function $reset() {
    forgetUser()
    loading.value = false
    initialized.value = false
  }

  return {
    user,
    finishLostSignOut,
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
