import { useNotificationsStore } from '@/stores'
import { processPoolResponse } from '@/api/processPoolResponse'
import { activeScopeId } from '@/api/activeScope'
import { Scope } from '@/api/scope'
import { handleSessionExpired } from '@/api/sessionExpired'
import {
  EarlierSessionError,
  watchForSessionChange,
  watchForSignIn,
} from '@/api/signIns'
import { handleUpdateRequired } from '@/api/updateRequired'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import { deletesSomethingGone } from '@/api/deletesSomethingGone'
import {
  AnsweredElsewhereError,
  wasAnsweredElsewhere,
} from '@/api/networkError'

export interface ApiResponse<T> {
  data: T
  status: number
  // The scopes a queued mutation changed (Sync-Mutation-Scopes): its
  // confirmation is a sync message for each that includes it
  syncScopes?: string[]
}
const DEFAULT_TIMEOUT_MS = 15_000
const NO_CONTENT = 204

export interface ApiError {
  message: string
  status: number
  // From the Retry-After header: the server asks to try again later, so
  // the failure is temporary (SYNC-G-104).
  retryAfterMs?: number
  // On a rejection: who changed what the request touched first (SYNC-G-604)
  conflictBy?: string
  // The session isn't of the user who made the change (SYNC-G-106)
  refusedAsAnothers?: boolean
}

// Retry-After is either a number of seconds or an HTTP date.
function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000)
  }
  const date = Date.parse(value)
  if (Number.isNaN(date)) {
    return undefined
  }
  return Math.max(0, date - Date.now())
}

export interface MutationOptions {
  silent?: boolean
  signal?: AbortSignal
  // Goes on when the page closes
  keepalive?: boolean
  // Queued commands (doc/sync/protocol-redesign.md, section 3): the same
  // numbers on every resend, so the server recognises it (SYNC-G-107).
  syncMutation?: SyncMutationHeaders
  // Sign-out names its client, so the server can forget its numbers
  syncClientId?: string
  // The fields an update changes, as its user saw them (SYNC-G-504)
  syncBase?: { objectType: string; objectId: string; values: object }
}

export interface SyncMutationHeaders {
  clientId: string
  mutationId: number
  // The latest mutation whose outcome this client has, so the server can
  // forget the outcomes up to it
  ackedMutationId?: number
  // Who made the change, so the server can refuse it when the session has
  // become another user's (SYNC-G-106)
  userId?: string
}

function getErrorMessage(status: number): string {
  switch (status) {
    case 400:
      return 'Something was wrong with that request. Check your input and try again.'
    case 401:
      return 'You need to log in to continue.'
    case 403:
      return "You don't have permission to do that."
    case 404:
      return "That couldn't be found. It may have been deleted."
    case 422:
      return 'Check your input and try again.'
    case 500:
      return 'Something went wrong on our end. Try again in a moment.'
    case 502:
    case 503:
    case 504:
      return 'The server is temporarily unavailable. Try again in a moment.'
    default:
      return 'Something went wrong. Please try again.'
  }
}

/**
 * Low-level HTTP client. Pure: no side effects on application state.
 *
 * Prefer the pool-aware `api` export below for reads that expect the
 * response to hydrate the object pool, and prefer `useMutation` (which
 * goes through the offline command queue) for writes that produce pool
 * changes. `rawApi` is for the handful of flows where neither applies:
 *  - auth (login, verify, logout, passkeys, email change)
 *  - session management
 *  - WebSocket ticket fetch
 *  - invite info/accept
 *  - finding which workspace an event is in, before opening it
 *  - internal use by the command queue itself when replaying mutations
 */
class RawApiClient {
  private baseUrl: string

  constructor(baseUrl = '/api') {
    this.baseUrl = baseUrl
  }

  async get<T>(
    path: string,
    options?: Pick<MutationOptions, 'signal' | 'silent'>
  ): Promise<ApiResponse<T>> {
    return this.request<T>('GET', path, undefined, options)
  }

  async post<T>(
    path: string,
    body?: unknown,
    options?: MutationOptions
  ): Promise<ApiResponse<T>> {
    return this.request<T>('POST', path, body, options)
  }

  async put<T>(
    path: string,
    body?: unknown,
    options?: MutationOptions
  ): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', path, body, options)
  }

  async patch<T>(
    path: string,
    body?: unknown,
    options?: MutationOptions
  ): Promise<ApiResponse<T>> {
    return this.request<T>('PATCH', path, body, options)
  }

  async delete<T>(
    path: string,
    options?: MutationOptions
  ): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', path, undefined, options)
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: MutationOptions
  ): Promise<ApiResponse<T>> {
    const url = `${this.baseUrl}${path}`
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-CSRF-Protection': '1',
      // The server 426s versions below its minimum; see protocolVersion.ts.
      'X-Client-Version': String(PROTOCOL_VERSION),
    }
    if (options?.syncBase) {
      // URI-encoded: header values must be ASCII
      headers['Sync-Base'] = encodeURIComponent(
        JSON.stringify(options.syncBase)
      )
    }
    if (options?.syncClientId) {
      headers['Sync-Client-ID'] = options.syncClientId
    }
    const sync = options?.syncMutation
    if (sync) {
      headers['Sync-Client-ID'] = sync.clientId
      headers['Sync-Mutation-ID'] = String(sync.mutationId)
      if (sync.ackedMutationId !== undefined) {
        headers['Sync-Acked-Mutation-ID'] = String(sync.ackedMutationId)
      }
      if (sync.userId !== undefined) {
        headers['Sync-User-ID'] = sync.userId
      }
    }

    const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
    const signal = options?.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal

    const signedInSince = watchForSignIn()
    const sessionChangedSince = watchForSessionChange()
    const response = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
      keepalive: options?.keepalive,
    })

    const queued = options?.syncMutation !== undefined
    // The queue sends its changes again or reports them itself, and a read
    // is no loss
    const lost = method !== 'GET' && !queued

    if (wasAnsweredElsewhere(response)) {
      console.error(
        `API ${method} ${url} was answered by something else: ${response.status}`
      )
      const error = new AnsweredElsewhereError()
      if (lost && !options?.silent) {
        useNotificationsStore().showError(error.message)
      }
      throw error
    }

    if (!response.ok) {
      // Redirect to login on 401 for non-auth endpoints
      const AUTH_PATHS = ['/auth/login-link', '/auth/verify', '/auth/me']
      const refusedSession =
        response.status === 401 && !AUTH_PATHS.some((p) => path.startsWith(p))
      if (refusedSession) {
        if (signedInSince()) {
          const error = new EarlierSessionError()
          if (lost && !options?.silent) {
            useNotificationsStore().showError(error.message)
          }
          throw error
        } else if (!sessionChangedSince()) {
          void handleSessionExpired()
        }
      }

      // 426: the server no longer supports this client's protocol version.
      // Switch into the blocking update-required flow, which force-applies
      // the pending service worker update and reloads.
      if (response.status === 426) {
        void handleUpdateRequired()
      }

      const errorBody = (await response.json().catch(() => null)) as {
        error?: unknown
      } | null
      const reported = errorBody?.error
      let serverMessage: string | undefined
      if (typeof reported === 'string') {
        serverMessage = reported
      }

      const error: ApiError = {
        message: serverMessage ?? response.statusText,
        status: response.status,
      }
      const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'))
      if (retryAfterMs !== undefined) {
        error.retryAfterMs = retryAfterMs
      }
      const conflictBy = response.headers.get('Sync-Conflict-By')
      if (conflictBy) {
        error.conflictBy = decodeURIComponent(conflictBy)
      }

      if (response.headers.get('Sync-Refused') === 'another-user') {
        error.refusedAsAnothers = true
      }

      console.error(
        `API ${method} ${url} failed: ${response.status} ${error.message}`
      )

      // The command queue treats a delete of something already gone as
      // success, so a "not found" toast here would contradict the outcome
      // the user sees. A 426 stays quiet too: the update-required overlay
      // is the messaging. A queued command the server asked to retry, or
      // failed on, stays queued, so a failure toast would be wrong too: the
      // queue shows one when it gives up. What was asked in a
      // session that ended isn't the business of whoever is there now, and
      // after a 401 the login page says so if this one ended.
      const alreadyDeleted = deletesSomethingGone(method, response.status)
      const queuedForRetry =
        queued && (retryAfterMs !== undefined || response.status >= 500)
      if (
        !options?.silent &&
        !alreadyDeleted &&
        !queuedForRetry &&
        (lost || !(refusedSession || sessionChangedSince())) &&
        response.status !== 426
      ) {
        const notificationsStore = useNotificationsStore()
        notificationsStore.showError(
          serverMessage || getErrorMessage(response.status)
        )
      }
      throw error
    }

    // An answer with no content has no body to parse
    let data = undefined as T
    if (response.status !== NO_CONTENT) {
      try {
        data = (await response.json()) as T
      } catch (parseError) {
        console.error(`API ${method} ${url} response parse failed:`, parseError)
        throw parseError
      }
    }
    const scopes = response.headers.get('Sync-Mutation-Scopes')
    if (scopes) {
      return { data, status: response.status, syncScopes: scopes.split(',') }
    }
    return { data, status: response.status }
  }
}

/**
 * Raw HTTP client. Use only for endpoints that don't return pool objects
 * or that need explicit control over pool hydration (see RawApiClient
 * docstring above for the list).
 */
export const rawApi = new RawApiClient()

/**
 * Pool-aware HTTP client for GET requests that return pool objects. The
 * response body is automatically passed through processPoolResponse so
 * entities land in the local object pool.
 *
 * Mutations are intentionally NOT exposed here — they must flow through
 * `useMutation` so they participate in the offline command queue and
 * optimistic-update lifecycle. If you need to call a mutation endpoint
 * without those guarantees (auth, session, invite, etc.), use `rawApi`.
 */
export const api = {
  async get<T>(
    path: string,
    options?: { signal?: AbortSignal }
  ): Promise<ApiResponse<T>> {
    // Snapshot the workspace at request time so a switch mid-flight doesn't
    // route the response into the new workspace's scope. Without this, a
    // stale GET for workspace A landing after switch to B would tag A's
    // objects with workspace:B and orphan them when B's scope is cleared.
    const wsId = activeScopeId()
    const scope = wsId ? Scope.workspace(wsId) : undefined
    const sessionChangedSince = watchForSessionChange()
    const response = await rawApi.get<T>(path, options)
    if (!sessionChangedSince()) {
      processPoolResponse(response.data, scope)
    }
    return response
  },
}
