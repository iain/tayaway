import { test, expect, APIRequestContext, Page } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  setupAuthenticatedPage,
  getWorkspaceId,
  addMemberToWorkspace,
  createDatedEvent,
  newApiContext,
  offsetDate,
  switchToWorkspace,
} from '../helpers'

const RUN_TAG = Date.now().toString(36)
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
    sessionToken = (await getTestSession(userContext, USER_EMAIL, 'User'))
      .token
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

  // Follows a link inside the running app, as a notification does
  async function followLink(page: Page, to: string) {
    await page.evaluate((path) => {
      window.history.pushState(null, '', path)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, to)
  }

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
    await expect(page.getByText('Event not found')).toBeVisible()
    await expect(
      page.getByTestId('current-workspace-name').first()
    ).not.toContainText(`Beta-${RUN_TAG}`)
  })

  test("an event in a workspace you're not in is not found", async ({
    page,
  }) => {
    await openWorkspaceA(page)
    await followLink(page, `/events/${strangersEvent}`)

    await expect(page.getByText('Event not found')).toBeVisible()
    await expect(page.getByText('Access denied')).toHaveCount(0)
  })

  test('a link from a workspace without events still opens the event', async ({
    page,
  }) => {
    const change = await userContext.patch(
      `${API_BASE}/api/workspaces/${workspaceA}`,
      { data: { features: ['tasks'] } }
    )
    expect(change.ok()).toBe(true)

    await openWorkspaceA(page)
    await followLink(page, `/events/${eventInB}`)

    await expectEventInB(page)
    await expect(page).toHaveURL(`/events/${eventInB}`)
  })
})
