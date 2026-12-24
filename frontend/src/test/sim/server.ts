// The real backend as the simulation's harness sees it: signing up users and
// asking for a scope's state, past the transport that the client sees it
// through.
import { readFileSync } from 'node:fs'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import type { PoolObject } from '@/types/pool'
import { realFetch, RealWebSocket } from './setup'

export const SIM_SERVER = 'http://localhost:9294'

export type SimUser = { id: string; email: string; cookie: string }

export const API_HEADERS = {
  'Content-Type': 'application/json',
  'X-CSRF-Protection': '1',
  'X-Client-Version': String(PROTOCOL_VERSION),
}

// Runs from frontend/, as every vitest config here does
export function minimumSupportedVersion(): number {
  const source = readFileSync(
    `${process.cwd()}/../backend/app/client_protocol.rb`,
    'utf8'
  )
  return Number(/MIN_SUPPORTED_VERSION = (\d+)/.exec(source)![1])
}

// Cookie header value from a response's Set-Cookie headers
export function cookiesOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((header) => header.split(';')[0])
    .join('; ')
}

export async function api<T>(
  user: SimUser,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<T> {
  const response = await realFetch(`${SIM_SERVER}/api${path}`, {
    method,
    headers: { ...API_HEADERS, Cookie: user.cookie, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(
      `${method} ${path}: ${response.status} ${await response.text()}`
    )
  }
  return (await response.json()) as T
}

// Another session for a user who has one already
export async function signIn(user: SimUser): Promise<SimUser> {
  const response = await realFetch(`${SIM_SERVER}/api/test/session`, {
    method: 'POST',
    headers: API_HEADERS,
    body: JSON.stringify({ email: user.email, name: 'Sim User' }),
  })
  if (!response.ok) {
    throw new Error(`sign-in: ${response.status} ${await response.text()}`)
  }
  return { ...user, cookie: cookiesOf(response) }
}

// A new user, signed in, and the workspace they start with
export async function signUp(name = 'Sim User'): Promise<{
  user: SimUser
  workspaceId: string
}> {
  const email = `sim-${crypto.randomUUID()}@example.com`
  const response = await realFetch(`${SIM_SERVER}/api/test/session`, {
    method: 'POST',
    headers: API_HEADERS,
    body: JSON.stringify({ email, name }),
  })
  if (!response.ok) {
    throw new Error(`sign-up: ${response.status} ${await response.text()}`)
  }
  const signedIn = { email, cookie: cookiesOf(response), id: '' }
  const me = await api<{ user_id: string }>(signedIn, 'GET', '/auth/me')
  const user = { ...signedIn, id: me.user_id }
  // Signing up through the test route makes the user a workspace of their own
  const { objects } = await api<{ objects: { id: string }[] }>(
    user,
    'GET',
    '/workspaces'
  )
  return { user, workspaceId: objects[0].id }
}

// A task list made on another device of the user
export async function createElsewhere(
  user: SimUser,
  workspaceId: string,
  name: string
): Promise<string> {
  const id = crypto.randomUUID()
  await api(user, 'POST', '/task-lists', {
    id,
    name,
    workspace_id: workspaceId,
  })
  return id
}

// What a client loading the scope from scratch receives
export async function scopeState(
  user: SimUser,
  scope: string
): Promise<PoolObject[]> {
  const { ticket } = await api<{ ticket: string }>(
    user,
    'POST',
    '/auth/ws-ticket'
  )
  const url = `${SIM_SERVER.replace('http', 'ws')}/ws?ticket=${encodeURIComponent(ticket)}&v=${PROTOCOL_VERSION}`
  const socket = new RealWebSocket(url)
  try {
    return await new Promise<PoolObject[]>((resolve, reject) => {
      socket.onerror = () => reject(new Error(`no state for ${scope}`))
      socket.onmessage = (event: MessageEvent) => {
        const message = JSON.parse(String(event.data))
        if (message.type === 'authenticated') {
          socket.send(JSON.stringify({ type: 'pull', scope }))
        } else if (
          message.type === 'sync' &&
          message.scope === scope &&
          message.reset
        ) {
          resolve(message.objects)
        }
      }
    })
  } finally {
    socket.close()
  }
}

// SYNC-G-805: an operator resets every scope of this user from the console
export async function forceReset(user: SimUser): Promise<void> {
  const response = await realFetch(`${SIM_SERVER}/api/test/force-reset`, {
    method: 'POST',
    headers: API_HEADERS,
    body: JSON.stringify({ user_id: user.id }),
  })
  if (!response.ok) {
    throw new Error(`force-reset: ${response.status} ${await response.text()}`)
  }
}

// SYNC-G-803: the change log as the nightly prune leaves it `days` from now
export async function compactChangeLog(days: number): Promise<void> {
  const response = await realFetch(
    `${SIM_SERVER}/api/test/compact-change-log`,
    {
      method: 'POST',
      headers: API_HEADERS,
      body: JSON.stringify({ days_later: days }),
    }
  )
  if (!response.ok) {
    throw new Error(`compaction: ${response.status} ${await response.text()}`)
  }
}
