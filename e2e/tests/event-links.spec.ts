import { test, expect, APIRequestContext, Page } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  setupAuthenticatedPage,
  getWorkspaceId,
  addMemberToWorkspace,
  createDatedEvent,
  followLink,
  newApiContext,
  offsetDate,
  switchToWorkspace,
} from '../helpers'

// Random, since workers that start together would share a time
const RUN_TAG = crypto.randomUUID().slice(0, 8)
const USER_EMAIL = `e2e-event-links-${RUN_TAG}@example.com`
const OTHER_EMAIL = `e2e-event-links-other-${RUN_TAG}@example.com`
const STRANGER_EMAIL = `e2e-event-links-stranger-${RUN_TAG}@example.com`

// An event's address doesn't name its workspace, so the app finds it from
// the event
test.describe('Links to events in another workspace', () => {
  let userContext: APIRequestContext
  let otherContext: APIRequestContext
  let strangerContext: APIRequestContext
  let sessionToken: string
  let workspaceA: string
  let workspaceB: string
  let eventInB: string
  let strangersEvent: string

  test.beforeAll(async ({ playwright }) => {
    userContext = await newApiContext(playwright)
    sessionToken = (await getTestSession(userContext, USER_EMAIL, 'User')).token
    workspaceA = await getWorkspaceId(userContext)

    otherContext = await newApiContext(playwright)
    await getTestSession(otherContext, OTHER_EMAIL, 'Other')
    workspaceB = await getWorkspaceId(otherContext)
    await addMemberToWorkspace(otherContext, workspaceB, USER_EMAIL)
    await otherContext.put(`${API_BASE}/api/test/workspace`, {
      data: { workspace_id: workspaceB, name: `Beta-${RUN_TAG}` },
    })
    eventInB = await createDatedEvent(
      otherContext,
      'Beta weekend',
      offsetDate(10),
      offsetDate(12)
    )

    strangerContext = await newApiContext(playwright)
    await getTestSession(strangerContext, STRANGER_EMAIL, 'Stranger')
    strangersEvent = await createDatedEvent(
      strangerContext,
      'Private party',
      offsetDate(10),
      offsetDate(12)
    )
  })

  test.afterAll(async () => {
    await userContext?.dispose()
    await otherContext?.dispose()
    await strangerContext?.dispose()
  })

  async function openWorkspaceA(page: Page) {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/workspaces/${workspaceA}/members`)
    await expect(page.getByTestId('page-title')).toContainText('Members', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
  }

  async function expectEventInB(page: Page) {
    await expect(page.getByTestId('event-name')).toHaveText('Beta weekend', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(
      page.getByTestId('current-workspace-name').first()
    ).toContainText(`Beta-${RUN_TAG}`)
  }

  // Someone whose own workspace has no events, and who is in B too
  async function tasksOnlyUser(
    playwright: Parameters<typeof newApiContext>[0],
    name: string
  ) {
    const email = `e2e-event-links-${name}-${RUN_TAG}@example.com`
    const context = await newApiContext(playwright)
    const { token } = await getTestSession(context, email, 'Tasks only')
    const tasksOnly = await getWorkspaceId(context)
    await addMemberToWorkspace(otherContext, workspaceB, email)
    const change = await context.patch(
      `${API_BASE}/api/workspaces/${tasksOnly}`,
      { data: { features: ['tasks'] } }
    )
    expect(change.ok()).toBe(true)
    return { token, context, tasksOnly }
  }

  test('a link followed in the app opens the event in its workspace', async ({
    page,
  }) => {
    await openWorkspaceA(page)
    await followLink(page, `/events/${eventInB}`)

    await expectEventInB(page)
    await expect(page).toHaveURL(`/events/${eventInB}`)
  })

  test('so does opening the app from the link', async ({ page }) => {
    await openWorkspaceA(page)
    await page.goto(`/events/${eventInB}/chores`)

    await expectEventInB(page)
    await expect(page.getByText('No chore roster')).toBeVisible()
  })

  test('switching away from an event stays switched', async ({ page }) => {
    await openWorkspaceA(page)
    await followLink(page, `/events/${eventInB}`)
    await expectEventInB(page)

    await switchToWorkspace(page, workspaceA)
    await expect(page).toHaveURL('/events')
    await expect(
      page.getByTestId('current-workspace-name').first()
    ).not.toContainText(`Beta-${RUN_TAG}`)
  })

  test("an event in a workspace you're not in is not found", async ({
    page,
  }) => {
    const created = await userContext.post(`${API_BASE}/api/events`, {
      data: {
        workspace_id: workspaceA,
        name: 'Alpha weekend',
        start_date: offsetDate(5),
        end_date: offsetDate(6),
      },
    })
    expect(created.ok()).toBe(true)
    await openWorkspaceA(page)
    await expect(page.getByTestId('event-name')).toHaveText('Alpha weekend')
    for (const tab of ['', '/expenses', '/days', '/chores']) {
      await followLink(page, `/events/${strangersEvent}${tab}`)

      await expect(page.getByText('Event not found')).toBeVisible()
      // Nor the bar of another event above it
      await expect(page.getByTestId('event-name')).toHaveCount(0)
      await page.waitForLoadState('networkidle')
      await expect(page.getByText('Access denied')).toHaveCount(0)
      await followLink(page, `/workspaces/${workspaceA}/members`)
      await expect(page.getByTestId('page-title')).toContainText('Members')
    }
  })

  test('a link followed offline opens the event, once back online if it is new', async ({
    page,
    playwright,
  }) => {
    const { token, context, tasksOnly } = await tasksOnlyUser(
      playwright,
      'offline'
    )
    await setupAuthenticatedPage(page, token)
    await page.goto(`/workspaces/${tasksOnly}/members`)
    await expect(page.getByTestId('page-title')).toContainText('Members', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    // Its page's code and its workspace are here once it has been open
    await followLink(page, `/events/${eventInB}`)
    await expectEventInB(page)
    await switchToWorkspace(page, tasksOnly)
    await expect(page).toHaveURL('/tasks')

    await page.context().setOffline(true)
    await followLink(page, `/events/${eventInB}`)
    await expectEventInB(page)

    // One made since then isn't here yet
    await switchToWorkspace(page, tasksOnly)
    await expect(page).toHaveURL('/tasks')
    const madeSince = await createDatedEvent(
      otherContext,
      'Beta picnic',
      offsetDate(20),
      offsetDate(21)
    )
    await followLink(page, `/events/${madeSince}`)
    await expect(page.getByText('Waiting for a connection…')).toBeVisible()

    await page.context().setOffline(false)
    await expect(page.getByTestId('event-name')).toHaveText('Beta picnic', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await context.dispose()
  })

  test('a link from a workspace without events still opens the event', async ({
    page,
    playwright,
  }) => {
    const { token, context, tasksOnly } = await tasksOnlyUser(
      playwright,
      'online'
    )
    await setupAuthenticatedPage(page, token)
    await page.goto(`/workspaces/${tasksOnly}/members`)
    await expect(page.getByTestId('page-title')).toContainText('Members', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await followLink(page, `/events/${eventInB}`)

    await expectEventInB(page)
    await expect(page).toHaveURL(`/events/${eventInB}`)

    await switchToWorkspace(page, tasksOnly)
    await expect(page).toHaveURL('/tasks')
    await page.goBack()
    await expectEventInB(page)
    await context.dispose()
  })
})
