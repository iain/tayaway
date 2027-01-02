import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { PROTOCOL_VERSION } from '../frontend/src/api/protocolVersion'

export const API_BASE = 'http://localhost:9293'

// Creates an API request context with the CSRF header required by the backend
// for all state-changing requests (POST/PUT/PATCH/DELETE).
export async function newApiContext(
  playwright: { request: { newContext: (options?: object) => Promise<APIRequestContext> } },
  options?: Record<string, unknown>
): Promise<APIRequestContext> {
  const { extraHTTPHeaders, ...rest } = options ?? {}
  return playwright.request.newContext({
    extraHTTPHeaders: {
      'X-CSRF-Protection': '1',
      // Pass the protocol version gate like any real client build
      // (doc/protocol-versioning.md).
      'X-Client-Version': String(PROTOCOL_VERSION),
      ...((extraHTTPHeaders as Record<string, string>) ?? {}),
    },
    ...rest,
  })
}

// Assertions that fire immediately after page.goto() need extra headroom for
// the frontend to fetch data and render. Everything else uses the 5 s default
// configured in playwright.config.ts.
export const PAGE_LOAD_TIMEOUT = 10_000

export interface PoolObject {
  id: string
  objectType: string
  [key: string]: unknown
}

export function getObjectByType<T extends PoolObject>(
  objects: PoolObject[],
  type: string
): T | undefined {
  return objects.find((o) => o.objectType === type) as T | undefined
}

export function getObjectsByType<T extends PoolObject>(
  objects: PoolObject[],
  type: string
): T[] {
  return objects.filter((o) => o.objectType === type) as T[]
}

const MAX_SESSION_ATTEMPTS = 8
const MAX_SESSION_DELAY = 3000

export async function getTestSession(
  request: APIRequestContext,
  email: string,
  name: string
): Promise<{ token: string; userId: string }> {
  for (let attempt = 0; attempt < MAX_SESSION_ATTEMPTS; attempt++) {
    let response
    try {
      response = await request.post(`${API_BASE}/api/test/session`, {
        data: { email, name },
        // Also when the context has it on: the checks below decide whether to
        // try again, and an error thrown here counts as a lost connection
        failOnStatusCode: false,
      })
    } catch (error) {
      // Connection error (ECONNREFUSED, etc.) — retry with backoff
      if (attempt < MAX_SESSION_ATTEMPTS - 1) {
        const delay =
          Math.min(200 * Math.pow(2, attempt), MAX_SESSION_DELAY) +
          Math.random() * 100
        await new Promise((r) => setTimeout(r, delay))
        continue
      }
      throw new Error('Failed to create test session: no answer', { cause: error })
    }
    if (response.ok()) {
      const body = await response.json()
      return { token: body.session_token, userId: body.user_id }
    }
    if (response.status() >= 500 && attempt < MAX_SESSION_ATTEMPTS - 1) {
      // Exponential backoff with jitter, capped to avoid long waits
      const delay =
        Math.min(200 * Math.pow(2, attempt), MAX_SESSION_DELAY) +
        Math.random() * 100
      await new Promise((r) => setTimeout(r, delay))
      continue
    }
    throw new Error(`Failed to create test session: ${response.status()}`)
  }
  throw new Error('Failed to create test session after retries')
}

export async function setupAuthenticatedPage(
  page: Page,
  token: string
): Promise<void> {
  await page.context().addCookies([
    {
      name: 'session_token',
      value: token,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
}

export async function createBareEvent(
  request: APIRequestContext,
  name = 'Test Event'
): Promise<string> {
  const response = await request.post(`${API_BASE}/api/events`, {
    data: { name, description: 'Test event' },
    failOnStatusCode: true,
  })
  const body = await response.json()
  const event = getObjectByType(body.objects, 'event')
  return event!.id
}

/** An event with explicit dates, with the creator RSVP'd as attending.
 *  Unlike `createResolvedEvent` (always upcoming), the window is the caller's
 *  — use `offsetDate(-1)` / `offsetDate(1)` for an event under way today. */
export async function createDatedEvent(
  request: APIRequestContext,
  name: string,
  startDate: string,
  endDate: string
): Promise<string> {
  const response = await request.post(`${API_BASE}/api/events`, {
    data: {
      name,
      description: 'Dated test event',
      start_date: startDate,
      end_date: endDate,
    },
    failOnStatusCode: true,
  })
  const body = await response.json()
  const event = getObjectByType(body.objects, 'event')
  const eventId = event!.id

  await request.post(`${API_BASE}/api/events/${eventId}/attendances`, {
    data: { status: 'going' },
    failOnStatusCode: true,
  })

  return eventId
}

export interface DateRangeInput {
  start_date: string
  end_date: string
}

// Read once: RESOLVED_EVENT_START is set when the tests load, and the days a
// test adds to it later still have to fit when midnight passes in between
const LOADED_AT = Date.now()

/** ISO `yyyy-mm-dd` for `days` from the day the tests were loaded (UTC), which
 *  is yesterday once midnight has passed. Use for date-relative fixtures so they
 *  don't rot as wall-clock time passes the literal. */
export function offsetDate(days: number): string {
  return new Date(LOADED_AT + days * 86_400_000).toISOString().slice(0, 10)
}

/** Pages a dialog's calendar forward to a month, as `futureCalendarDate` labels
 *  it. Fails when the month doesn't come up within a year. */
export async function goToMonth(dialog: Locator, monthLabel: string): Promise<void> {
  const next = dialog.getByRole('button', { name: /next/i })
  await expect(next).toBeVisible()
  const month = dialog.getByText(monthLabel)
  for (let pages = 0; pages < 12 && !(await month.isVisible()); pages++) {
    await next.click()
  }
  await expect(month).toBeVisible()
}

/** A future date `monthsAhead` out on day-of-month `day`, with the pieces a
 *  calendar-picker test needs: the ISO id for the `calendar-day-…` testid, the
 *  "Month YYYY" header to navigate to, and the "Mon D" text the app renders.
 *  Built from local Date parts to match the app's TZ-safe date parsing
 *  (new Date(y, m-1, d)), so the rendered short date is exact. Pick mid-month
 *  days to keep a multi-day range inside a single month. */
export function futureCalendarDate(monthsAhead: number, day: number) {
  const base = new Date()
  const d = new Date(base.getFullYear(), base.getMonth() + monthsAhead, day)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    iso: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    monthLabel: d.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    }),
    shortDate: d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    }),
  }
}

// Default options for an *open* poll. Fixed dates are fine: an open poll's
// state is gated by its deadline (always set in the future), not by where its
// candidate ranges fall, and the one test that closes onto these and asserts
// the resulting "Jun" display is deterministic regardless of today.
const DEFAULT_POLL_RANGES: DateRangeInput[] = [
  { start_date: '2026-06-01', end_date: '2026-06-07' },
  { start_date: '2026-06-15', end_date: '2026-06-20' },
]

// The window a resolved event lands on. Relative to today so the event is
// always upcoming — some UI gates on whether the event has started (e.g.
// reopening a poll), and downstream fixtures (expenses, RSVPs, chores) hang
// their own dates off this window. Callers needing specific dates pass them in.
export const RESOLVED_EVENT_START = offsetDate(14)
export const RESOLVED_EVENT_END = offsetDate(20)

const RESOLVED_POLL_RANGES: DateRangeInput[] = [
  { start_date: RESOLVED_EVENT_START, end_date: RESOLVED_EVENT_END },
]

export async function createEventWithPoll(
  request: APIRequestContext,
  name = 'Test Event',
  ranges: DateRangeInput[] = DEFAULT_POLL_RANGES
): Promise<{
  eventId: string
  dateRangeIds: string[]
  dateRangeId: string
  workspaceId: string
}> {
  const eventResponse = await request.post(`${API_BASE}/api/events`, {
    data: { name, description: 'Test event with poll' },
    failOnStatusCode: true,
  })
  const eventBody = await eventResponse.json()
  const event = getObjectByType(eventBody.objects, 'event')
  const eventId = event!.id

  const deadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  await request.post(`${API_BASE}/api/events/${eventId}/poll`, {
    data: { deadline },
    failOnStatusCode: true,
  })

  const responses = await Promise.all(
    ranges.map((data) =>
      request.post(`${API_BASE}/api/events/${eventId}/poll/date-ranges`, {
        data,
        failOnStatusCode: true,
      })
    )
  )
  const bodies = await Promise.all(responses.map((res) => res.json()))
  const dateRangeIds = bodies.map(
    (body) => getObjectByType(body.objects, 'dateRange')!.id
  )

  return {
    eventId,
    dateRangeIds,
    dateRangeId: dateRangeIds[0]!,
    workspaceId: event!.workspaceId as string,
  }
}

export async function getWorkspaceId(
  request: APIRequestContext
): Promise<string> {
  const response = await request.get(`${API_BASE}/api/workspaces`)
  const body = await response.json()
  const workspace = getObjectByType(body.objects, 'workspace')
  if (!workspace) throw new Error('No workspace found for this user')
  return workspace.id
}

export async function createTaskList(
  request: APIRequestContext,
  workspaceId: string,
  name = 'Test List'
): Promise<string> {
  const response = await request.post(`${API_BASE}/api/task-lists`, {
    data: { workspace_id: workspaceId, name },
    failOnStatusCode: true,
  })
  const body = await response.json()
  const taskList = getObjectByType(body.objects, 'taskList')
  return taskList!.id
}

export async function addTaskItem(
  request: APIRequestContext,
  taskListId: string,
  content = 'Test item'
): Promise<string> {
  const response = await request.post(
    `${API_BASE}/api/task-lists/${taskListId}/items`,
    { data: { content }, failOnStatusCode: true }
  )
  const body = await response.json()
  // AddItem returns the full task list with all items; find the specific one by content
  const items = getObjectsByType(body.objects, 'taskItem')
  const item = items.find((i) => (i as { content: string }).content === content)
  return item!.id
}

export async function addMemberToWorkspace(
  request: APIRequestContext,
  workspaceId: string,
  email: string
): Promise<string> {
  const response = await request.post(`${API_BASE}/api/test/add-member`, {
    data: { workspace_id: workspaceId, email },
    failOnStatusCode: true,
  })
  const body = await response.json()
  return body.member_id
}

export async function createResolvedEvent(
  request: APIRequestContext,
  name = 'Test Event',
  ranges: DateRangeInput[] = RESOLVED_POLL_RANGES
): Promise<{ eventId: string; winnerDateRangeId: string }> {
  const { eventId, dateRangeIds } = await createEventWithPoll(
    request,
    name,
    ranges
  )

  await request.post(`${API_BASE}/api/events/${eventId}/votes`, {
    data: { date_range_id: dateRangeIds[0], response: 'yes' },
    failOnStatusCode: true,
  })

  await request.post(`${API_BASE}/api/events/${eventId}/poll/close`, {
    data: { selected_date_range_id: dateRangeIds[0] },
    failOnStatusCode: true,
  })

  return { eventId, winnerDateRangeId: dateRangeIds[0] }
}

// Follows a link inside the running app, as a notification does
export async function followLink(
  page: import('@playwright/test').Page,
  to: string
) {
  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, to)
}

export async function switchToWorkspace(
  page: import('@playwright/test').Page,
  id: string
) {
  await page.getByTestId('workspace-switcher-trigger').first().click()
  await page
    .locator(`[data-testid="workspace-switcher-option"][data-workspace-id="${id}"]`)
    .first()
    .click()
}

// "YYYY-MM-DD" in the workspace's zone, `days` calendar days from today
// there. Counted on the date, not in milliseconds, so a clock change in
// between can't move it to another day.
export function civilDate(timeZone: string, days: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  const date = new Date(`${today}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
