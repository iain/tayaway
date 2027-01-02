import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from './scope'
import { provideActiveScopeId } from './activeScope'
import type { ApiError } from './client'
import { isNetworkError } from './networkError'

const mockHandleSessionExpired = vi.fn()
vi.mock('@/api/sessionExpired', () => ({
  handleSessionExpired: mockHandleSessionExpired,
}))

const mockHandleUpdateRequired = vi.fn()
vi.mock('@/api/updateRequired', () => ({
  handleUpdateRequired: mockHandleUpdateRequired,
}))

// Shared so tests can assert on toast behaviour across calls
const mockShowError = vi.fn()
vi.mock('@/stores', () => ({
  useNotificationsStore: vi.fn(() => ({ showError: mockShowError })),
  useObjectPoolStore: vi.fn(() => ({
    importObjects: vi.fn(),
    remove: vi.fn(),
  })),
}))

const workspaceStore = { currentWorkspaceId: null as string | null }
vi.mock('@/stores/workspace', () => ({
  useWorkspaceStore: vi.fn(() => workspaceStore),
  WORKSPACE_ID_STORAGE_KEY: 'tayaway:workspaceId',
}))
provideActiveScopeId(() => workspaceStore.currentWorkspaceId)

const mockProcessPoolResponse = vi.fn()
vi.mock('@/api/processPoolResponse', () => ({
  processPoolResponse: mockProcessPoolResponse,
}))

// Import after mocks are set up. Tests exercise the raw client for the
// request/401/error logic and the pool-aware `api.get` for scope snapshotting.
const { rawApi, api } = await import('./client')

function mockFetchResponse(
  status: number,
  body: unknown,
  ok: boolean = status >= 200 && status < 300,
  headers: Record<string, string> = {}
) {
  const jsonFn = vi.fn().mockResolvedValue(body)
  const response = {
    ok,
    status,
    statusText: String(status),
    json: jsonFn,
    headers: new Headers({ 'Content-Type': 'application/json', ...headers }),
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  return { jsonFn }
}

describe("an error page that isn't the app's", () => {
  const page = (status: number, headers: Record<string, string> = {}) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html>Log in to the wifi</html>', {
            status,
            headers: { 'Content-Type': 'text/html', ...headers },
          })
      )
    )

  beforeEach(() => {
    setActivePinia(createPinia())
    mockShowError.mockClear()
    mockHandleSessionExpired.mockReset()
    mockHandleUpdateRequired.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  // 405: a portal that serves its page as a file refuses any change
  it.each([401, 403, 404, 405, 410, 426, 511])(
    '[SYNC-G-104] is no answer to the request when its status is %i',
    async (status) => {
      page(status)

      const error: unknown = await rawApi
        .delete('/events/1', {
          syncMutation: { clientId: 'c-1', mutationId: 1 },
        })
        .catch((e) => e)

      expect(isNetworkError(error)).toBe(true)
      expect(error).not.toHaveProperty('status')
      expect(mockShowError).not.toHaveBeenCalled()
      expect(mockHandleSessionExpired).not.toHaveBeenCalled()
      expect(mockHandleUpdateRequired).not.toHaveBeenCalled()
    }
  )

  // The queue sends its changes again, but nothing else does
  it('says so when a change that is not queued is lost', async () => {
    page(403)

    await expect(rawApi.delete('/auth/sessions/1')).rejects.toThrow()

    expect(mockShowError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't reach the server. Try again in a moment."
    )
  })

  it.each([
    ['a read', () => rawApi.get('/events')],
    ['a silent change', () => rawApi.post('/x', {}, { silent: true })],
  ])('shows no error for %s', async (_what, send) => {
    page(403)

    await expect(send()).rejects.toThrow()

    expect(mockShowError).not.toHaveBeenCalled()
  })

  // Sending the same request again would only get the same answer
  it.each([400, 413, 414, 431])(
    'refuses the request itself when its status is %i',
    async (status) => {
      page(status)

      await expect(rawApi.put('/events/1', {})).rejects.toMatchObject({
        status,
      })
    }
  )

  it("tells the app's own answers without a body by their request id", async () => {
    page(404, { 'Content-Type': '', 'X-Request-ID': 'request-1' })

    await expect(rawApi.get('/nowhere')).rejects.toMatchObject({ status: 404 })
  })
})

describe('toast suppression for a DELETE of something gone', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockShowError.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  // A 404 or 410 on DELETE means the object is already gone server-side —
  // the command queue treats it as success, so a "not found" toast would
  // just confuse (and it fires before the queue can intervene).
  it.each([404, 410])('does not toast a %i on DELETE', async (status) => {
    mockFetchResponse(status, { error: 'Task item not found' }, false)

    await expect(rawApi.delete('/task-items/x')).rejects.toMatchObject({
      status,
    })

    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('still toasts a 404 on other methods', async () => {
    mockFetchResponse(404, { error: 'Task item not found' }, false)

    await expect(rawApi.get('/task-items/x')).rejects.toMatchObject({
      status: 404,
    })

    expect(mockShowError).toHaveBeenCalledWith('Task item not found')
  })
})

describe('Retry-After', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockShowError.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("[SYNC-G-104] passes the server's retry hint on to the caller", async () => {
    mockFetchResponse(429, { error: 'Rate limit exceeded' }, false, {
      'Retry-After': '45',
    })

    await expect(rawApi.post('/invites', {})).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 45_000,
    })
  })

  it('[SYNC-G-604] passes on who changed it first', async () => {
    mockFetchResponse(422, { error: 'Nope' }, false, {
      'Sync-Conflict-By': encodeURIComponent('Zoë'),
    })

    await expect(rawApi.post('/x', {})).rejects.toMatchObject({
      conflictBy: 'Zoë',
    })
  })

  it('leaves the hint out when the server gives none', async () => {
    mockFetchResponse(409, { error: 'Conflict' }, false)

    const error: unknown = await rawApi.post('/invites', {}).catch((e) => e)

    expect(error).not.toHaveProperty('retryAfterMs')
  })

  // The queue keeps the command and retries it; a toast saying it failed
  // would contradict that.
  it('[SYNC-G-104] does not toast a queued command the server asked to retry', async () => {
    mockFetchResponse(429, { error: 'Rate limit exceeded' }, false, {
      'Retry-After': '45',
    })

    await rawApi
      .post('/invites', {}, { syncMutation: { clientId: 'c', mutationId: 1 } })
      .catch(() => {})

    expect(mockShowError).not.toHaveBeenCalled()
  })

  it.each([500, 503, 520])(
    '[SYNC-G-104] does not toast a queued command the server failed on with a %i',
    async (status) => {
      mockFetchResponse(status, { error: 'Failed' }, false)

      await expect(
        rawApi.post(
          '/invites',
          {},
          { syncMutation: { clientId: 'c', mutationId: 1 } }
        )
      ).rejects.toMatchObject({ status })

      expect(mockShowError).not.toHaveBeenCalled()
    }
  )
})

describe('sync mutation headers', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-504] sends the values the user saw', async () => {
    mockFetchResponse(200, {})

    await rawApi.put(
      '/events/1',
      {},
      {
        syncBase: {
          objectType: 'event',
          objectId: '1',
          values: { name: 'Café' },
        },
      }
    )

    const init = vi.mocked(fetch).mock.calls[0]![1]!
    const header = (init.headers as Record<string, string>)['Sync-Base']!
    expect(JSON.parse(decodeURIComponent(header))).toEqual({
      objectType: 'event',
      objectId: '1',
      values: { name: 'Café' },
    })
  })

  it('[SYNC-G-107] sends the client and mutation numbers of a queued command', async () => {
    mockFetchResponse(200, {})

    await rawApi.put(
      '/events/1',
      {},
      {
        syncMutation: { clientId: 'c-1', mutationId: 7, ackedMutationId: 6 },
      }
    )

    const init = vi.mocked(fetch).mock.calls[0]![1]!
    expect(init.headers).toMatchObject({
      'Sync-Client-ID': 'c-1',
      'Sync-Mutation-ID': '7',
      'Sync-Acked-Mutation-ID': '6',
    })
  })
})

describe('ApiClient console logging', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('logs to console.error on HTTP error', async () => {
    mockFetchResponse(500, { error: 'Internal Server Error' }, false)

    await expect(rawApi.get('/events')).rejects.toMatchObject({ status: 500 })

    expect(console.error).toHaveBeenCalledOnce()
    const call = vi.mocked(console.error).mock.calls[0]!
    expect(call[0]).toMatch(/GET/)
    expect(call[0]).toMatch(/\/api\/events/)
    expect(call[0]).toMatch(/500/)
  })

  it('includes the server error message in the console.error call', async () => {
    mockFetchResponse(404, { error: 'Not found' }, false)

    await expect(rawApi.get('/events/missing')).rejects.toMatchObject({
      status: 404,
    })

    const call = vi.mocked(console.error).mock.calls[0]!
    expect(call[0]).toMatch(/Not found/)
  })

  it('logs to console.error when response JSON parse fails', async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: '200',
      json: vi.fn().mockRejectedValue(new SyntaxError('Unexpected token')),
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

    await expect(rawApi.get('/events')).rejects.toBeInstanceOf(SyntaxError)

    expect(console.error).toHaveBeenCalledOnce()
    const call = vi.mocked(console.error).mock.calls[0]!
    expect(call[0]).toMatch(/GET/)
    expect(call[0]).toMatch(/\/api\/events/)
    expect(call[0]).toMatch(/parse failed/)
  })

  it('does not log on successful request', async () => {
    mockFetchResponse(200, { objects: [] })

    await rawApi.get('/events')

    expect(console.error).not.toHaveBeenCalled()
  })
})

describe('client protocol version header', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sends X-Client-Version with the protocol version on every request', async () => {
    const { PROTOCOL_VERSION } = await import('./protocolVersion')
    mockFetchResponse(200, { objects: [] })

    await rawApi.get('/events')

    const init = vi.mocked(fetch).mock.calls[0]![1] as RequestInit
    expect(init.headers).toMatchObject({
      'X-Client-Version': String(PROTOCOL_VERSION),
    })
  })
})

describe('ApiClient 401 interceptor', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockHandleSessionExpired.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('calls handleSessionExpired on 401 from regular endpoints', async () => {
    mockFetchResponse(401, { error: 'Unauthorized' }, false)

    await expect(rawApi.get('/events')).rejects.toMatchObject({ status: 401 })
    expect(mockHandleSessionExpired).toHaveBeenCalledOnce()
  })

  it.each(['/auth/login-link', '/auth/verify', '/auth/me'])(
    'does not call handleSessionExpired on 401 from %s',
    async (path) => {
      mockFetchResponse(401, { error: 'Unauthorized' }, false)

      await expect(rawApi.post(path, {})).rejects.toMatchObject({ status: 401 })
      expect(mockHandleSessionExpired).not.toHaveBeenCalled()
    }
  )

  // Whether the session really ended isn't known yet. If it did, the login
  // page says so; if not, the queue sends the change again.
  it.each([
    ['a read', () => rawApi.get('/events')],
    [
      'a queued change',
      () =>
        rawApi.put(
          '/events/1',
          {},
          { syncMutation: { clientId: 'c-1', mutationId: 1 } }
        ),
    ],
  ])('shows no error for a 401 on %s', async (_what, send) => {
    mockShowError.mockClear()
    mockFetchResponse(401, { error: 'Unauthorized' }, false)

    await expect(send()).rejects.toMatchObject({ status: 401 })

    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('calls handleSessionExpired on 401 from /auth/ws-ticket', async () => {
    mockFetchResponse(401, { error: 'Unauthorized' }, false)

    await expect(rawApi.post('/auth/ws-ticket')).rejects.toMatchObject({
      status: 401,
    })
    expect(mockHandleSessionExpired).toHaveBeenCalledOnce()
  })

  it('does not call handleSessionExpired on non-401 errors', async () => {
    mockFetchResponse(403, { error: 'Forbidden' }, false)

    await expect(rawApi.get('/events')).rejects.toMatchObject({ status: 403 })
    expect(mockHandleSessionExpired).not.toHaveBeenCalled()
  })
})

describe('ApiClient 426 interceptor', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockHandleUpdateRequired.mockReset()
    mockShowError.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('[SYNC-G-802] switches into the update-required flow on 426', async () => {
    mockFetchResponse(426, { error: 'Client update required' }, false)

    await expect(rawApi.get('/events')).rejects.toMatchObject({ status: 426 })
    expect(mockHandleUpdateRequired).toHaveBeenCalledOnce()
  })

  it('does not toast a 426 — the blocking overlay is the messaging', async () => {
    mockFetchResponse(426, { error: 'Client update required' }, false)

    await expect(rawApi.post('/events', {})).rejects.toMatchObject({
      status: 426,
    })
    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('does not trigger the update-required flow on other errors', async () => {
    mockFetchResponse(500, { error: 'Internal Server Error' }, false)

    await expect(rawApi.get('/events')).rejects.toMatchObject({ status: 500 })
    expect(mockHandleUpdateRequired).not.toHaveBeenCalled()
  })
})

describe('api.get workspace-scope snapshot', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockProcessPoolResponse.mockReset()
    workspaceStore.currentWorkspaceId = null
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('tags the response with the workspace that was active at request time, not at response time', async () => {
    workspaceStore.currentWorkspaceId = 'ws-A'

    let resolveFetch: (value: unknown) => void = () => {}
    const fetchPromise = new Promise((resolve) => {
      resolveFetch = resolve
    })
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(fetchPromise))

    const inFlight = api.get('/events')
    workspaceStore.currentWorkspaceId = 'ws-B'

    resolveFetch({
      ok: true,
      status: 200,
      statusText: '200',
      json: vi.fn().mockResolvedValue({ objects: [] }),
      headers: new Headers(),
    })
    await inFlight

    expect(mockProcessPoolResponse).toHaveBeenCalledOnce()
    expect(mockProcessPoolResponse.mock.calls[0]![1]).toBe(
      Scope.workspace('ws-A')
    )
  })

  it('passes undefined scope when no workspace is active', async () => {
    workspaceStore.currentWorkspaceId = null
    mockFetchResponse(200, { objects: [] })

    await api.get('/events')

    expect(mockProcessPoolResponse).toHaveBeenCalledOnce()
    expect(mockProcessPoolResponse.mock.calls[0]![1]).toBeUndefined()
  })
})

describe('rawApi requests and failures', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockShowError.mockClear()
    mockHandleSessionExpired.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function sent(): { url: string; init: RequestInit } {
    const [url, init] = vi.mocked(fetch).mock.calls[0]!
    return { url: url as string, init: init! }
  }

  function sentHeaders(): Record<string, string> {
    return sent().init.headers as Record<string, string>
  }

  async function failure(promise: Promise<unknown>): Promise<ApiError> {
    return (await promise.catch((e: unknown) => e)) as ApiError
  }

  it.each([
    ['get', 'GET', undefined],
    ['post', 'POST', '{"a":1}'],
    ['put', 'PUT', '{"a":1}'],
    ['patch', 'PATCH', '{"a":1}'],
    ['delete', 'DELETE', undefined],
  ] as const)(
    '%s sends a JSON %s under /api, with the CSRF header',
    async (name, method, body) => {
      mockFetchResponse(200, { ok: true })

      const response =
        name === 'get' || name === 'delete'
          ? await rawApi[name]('/things/1')
          : await rawApi[name]('/things/1', { a: 1 })

      expect(response).toEqual({ data: { ok: true }, status: 200 })
      expect(sent().url).toBe('/api/things/1')
      expect(sent().init.method).toBe(method)
      expect(sent().init.body).toBe(body)
      expect(sentHeaders()).toMatchObject({
        'Content-Type': 'application/json',
        'X-CSRF-Protection': '1',
      })
    }
  )

  it('leaves out the acknowledged mutation when there is none', async () => {
    mockFetchResponse(200, {})

    await rawApi.post(
      '/x',
      {},
      {
        syncMutation: { clientId: 'c-1', mutationId: 3 },
      }
    )

    expect(sentHeaders()).not.toHaveProperty('Sync-Acked-Mutation-ID')
  })

  it('[SYNC-G-106] names who made a queued change', async () => {
    mockFetchResponse(200, {})

    await rawApi.post(
      '/x',
      {},
      { syncMutation: { clientId: 'c-1', mutationId: 3, userId: 'user-1' } }
    )

    expect(sentHeaders()['Sync-User-ID']).toBe('user-1')
  })

  it("tells when a change was refused as another user's", async () => {
    mockFetchResponse(409, { error: 'No' }, false, {
      'Retry-After': '5',
      'Sync-Refused': 'another-user',
    })

    await expect(rawApi.post('/x', {})).rejects.toMatchObject({
      refusedAsAnothers: true,
    })
  })

  it('names the client on sign-out', async () => {
    mockFetchResponse(200, {})

    await rawApi.post('/auth/logout', {}, { syncClientId: 'c-1' })

    expect(sentHeaders()['Sync-Client-ID']).toBe('c-1')
  })

  it('returns the scopes a mutation changed', async () => {
    mockFetchResponse(200, {}, true, {
      'Sync-Mutation-Scopes': 'workspace:ws-1,user:u-1',
    })

    expect(await rawApi.post('/x', {})).toEqual({
      data: {},
      status: 200,
      syncScopes: ['workspace:ws-1', 'user:u-1'],
    })
  })

  it.each([
    [
      400,
      'Something was wrong with that request. Check your input and try again.',
    ],
    [401, 'You need to log in to continue.'],
    [403, "You don't have permission to do that."],
    [404, "That couldn't be found. It may have been deleted."],
    [422, 'Check your input and try again.'],
    [500, 'Something went wrong on our end. Try again in a moment.'],
    [502, 'The server is temporarily unavailable. Try again in a moment.'],
    [503, 'The server is temporarily unavailable. Try again in a moment.'],
    [504, 'The server is temporarily unavailable. Try again in a moment.'],
    [418, 'Something went wrong. Please try again.'],
  ])(
    'toasts a %i without a message of its own as "%s"',
    async (status, message) => {
      mockFetchResponse(status, {}, false)

      const error = await failure(rawApi.post('/auth/verify', {}))

      expect(mockShowError).toHaveBeenCalledWith(message)
      expect(error).toEqual({ message: String(status), status })
    }
  )

  it.each([
    ['no body', null],
    ['a body without an error', { detail: 'x' }],
    ['an error that is not text', { error: { code: 1 } }],
  ])(
    'falls back to the status when the server sends %s',
    async (_label, body) => {
      mockFetchResponse(500, body, false)

      const error = await failure(rawApi.get('/x'))

      expect(error.message).toBe('500')
      expect(mockShowError).toHaveBeenCalledWith(
        'Something went wrong on our end. Try again in a moment.'
      )
    }
  )

  it('falls back to the status when the error body is not JSON', async () => {
    mockFetchResponse(500, null, false)
    const response = await vi.mocked(fetch)('')
    vi.mocked(response.json).mockRejectedValue(new SyntaxError('not JSON'))

    const error = await failure(rawApi.get('/x'))

    expect(error).toEqual({ message: '500', status: 500 })
  })

  it('toasts a DELETE that failed for another reason than being gone', async () => {
    mockFetchResponse(500, { error: 'Boom' }, false)

    await failure(rawApi.delete('/things/1'))

    expect(mockShowError).toHaveBeenCalledWith('Boom')
  })

  it('stays quiet when asked to', async () => {
    mockFetchResponse(500, { error: 'Boom' }, false)

    const error = await failure(rawApi.post('/x', {}, { silent: true }))

    expect(error.message).toBe('Boom')
    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('expires the session on a 401 from an auth path with a query', async () => {
    mockFetchResponse(401, {}, false)
    await failure(rawApi.get('/auth/verify?token=abc'))
    expect(mockHandleSessionExpired).not.toHaveBeenCalled()

    mockFetchResponse(401, {}, false)
    await failure(rawApi.get('/events/auth/me'))
    expect(mockHandleSessionExpired).toHaveBeenCalledOnce()
  })

  it('does not toast a queued command that the server asked to retry', async () => {
    mockFetchResponse(503, {}, false, { 'Retry-After': '5' })

    await failure(
      rawApi.post('/x', {}, { syncMutation: { clientId: 'c', mutationId: 1 } })
    )

    expect(mockShowError).not.toHaveBeenCalled()
  })

  it('toasts a queued command that failed for good', async () => {
    mockFetchResponse(422, { error: 'Nope' }, false)

    await failure(
      rawApi.post('/x', {}, { syncMutation: { clientId: 'c', mutationId: 1 } })
    )

    expect(mockShowError).toHaveBeenCalledWith('Nope')
  })

  it('toasts a retry hint on a request nobody will retry', async () => {
    mockFetchResponse(503, { error: 'Busy' }, false, { 'Retry-After': '5' })

    await failure(rawApi.post('/x', {}))

    expect(mockShowError).toHaveBeenCalledWith('Busy')
  })

  it('leaves out who changed it first when the server does not say', async () => {
    mockFetchResponse(422, { error: 'Nope' }, false)

    expect(await failure(rawApi.post('/x', {}))).not.toHaveProperty(
      'conflictBy'
    )
  })

  it.each([
    ['seconds', '2', 2000],
    ['negative seconds', '-5', 0],
    ['an HTTP date', 'Thu, 01 Jan 2026 00:00:30 GMT', 30_000],
    ['an HTTP date in the past', 'Wed, 31 Dec 2025 23:59:00 GMT', 0],
  ])('reads a Retry-After in %s', async (_label, header, ms) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    mockFetchResponse(503, {}, false, { 'Retry-After': header })

    expect((await failure(rawApi.get('/x'))).retryAfterMs).toBe(ms)
  })

  it('ignores a Retry-After it cannot read', async () => {
    mockFetchResponse(503, {}, false, { 'Retry-After': 'soon' })

    expect(await failure(rawApi.get('/x'))).not.toHaveProperty('retryAfterMs')
  })
})

describe('an answer without a body', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  // The sync reports route answers 204: treating that as a failure made the
  // reporter resend every batch it had already delivered
  it('[SYNC-G-1102] takes a 204 as success, with nothing to read', async () => {
    const json = vi.fn().mockRejectedValue(new SyntaxError('Unexpected end'))
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 204,
        json,
        headers: new Headers(),
      })
    )

    const response = await rawApi.post('/sync/reports', {})

    expect(response).toEqual({ data: undefined, status: 204 })
    expect(json).not.toHaveBeenCalled()
  })
})

describe('request time limit', () => {
  // Answers nothing, until its signal stops it
  function stubHangingFetch(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const signal = init.signal!
        signal.throwIfAborted()
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        })
      })
    )
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  // A request on a connection that has stopped delivering would otherwise
  // hold the queue until the browser gives up
  it.each(['get', 'post', 'put', 'patch', 'delete'] as const)(
    '[SYNC-G-1006] gives up on a %s that gets no answer within 15 seconds',
    async (method) => {
      const limit = new AbortController()
      const timeout = vi
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValue(limit.signal)
      stubHangingFetch()

      const request = rawApi[method]('/x').catch((e: unknown) => e)
      limit.abort(new DOMException('timed out', 'TimeoutError'))

      expect(timeout).toHaveBeenCalledWith(15_000)
      expect(await request).toMatchObject({ name: 'TimeoutError' })
    }
  )

  it('stops a request when its caller aborts it', async () => {
    stubHangingFetch()
    const caller = new AbortController()

    const request = rawApi
      .get('/x', { signal: caller.signal })
      .catch((e: unknown) => e)
    caller.abort()

    expect(await request).toMatchObject({ name: 'AbortError' })
  })

  it("doesn't wait for an answer when its caller had aborted it already", async () => {
    stubHangingFetch()

    const request = rawApi.get('/x', { signal: AbortSignal.abort() })

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  })
})
