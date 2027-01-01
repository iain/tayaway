import { test, expect, Page, APIRequestContext } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getObjectsByType,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'

// The command queue's self-retry exists for fetch failures too brief to drop
// the WebSocket — no reconnect ever fires processQueue, so the queue must
// replay on its own, surface the pending pill meanwhile, and roll the
// optimistic change back (with a toast) if the server permanently rejects it.

// Fail mutation requests at the network level while leaving GETs and the
// auth endpoints (ws-ticket!) alone, so the WebSocket stays authenticated.
async function blockMutations(page: Page): Promise<void> {
  await page.route('**/api/**', (route) => {
    const request = route.request()
    if (request.method() === 'GET' || request.url().includes('/api/auth/')) {
      return route.fallback()
    }
    return route.abort('failed')
  })
}

async function queueTaskListCreate(page: Page, name: string): Promise<void> {
  await page.goto('/tasks')
  await expect(page.getByTestId('page-title')).toContainText('Tasks', {
    timeout: PAGE_LOAD_TIMEOUT,
  })

  await blockMutations(page)

  await page.getByTestId('add-task-list-button').click()
  await page.getByTestId('new-list-name-input').fill(name)
  await page.getByTestId('submit-button').click()

  // The create is queued: optimistic card, offline toast, pending pill.
  await expect(
    page.getByText('Task list will be created when back online')
  ).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('main').getByText(name)).toBeVisible()
  await expect(page.getByTestId('pending-changes-pill')).toBeVisible({
    timeout: 10_000,
  })
}

test.describe('Offline command queue', () => {
  let apiContext: APIRequestContext

  test.afterEach(async () => {
    await apiContext.dispose()
  })

  test('[SYNC-G-104] replays a queued change on its own once the network recovers', async ({
    page,
    playwright,
  }) => {
    apiContext = await newApiContext(playwright)
    const { token } = await getTestSession(
      apiContext,
      `offline-queue-retry-${crypto.randomUUID()}@example.com`,
      'Queue Retry User'
    )
    await setupAuthenticatedPage(page, token)

    await queueTaskListCreate(page, 'Offline Retry List')

    // Network recovers. Nothing else triggers a replay (the socket never
    // dropped) — the queue's own retry must fire within its backoff window.
    await page.unroute('**/api/**')

    await expect(page.getByTestId('pending-changes-pill')).toBeHidden({
      timeout: 20_000,
    })
    await expect(
      page.getByRole('main').getByText('Offline Retry List')
    ).toBeVisible()

    // The replay reached the server, not just the local pool.
    const workspaceId = await getWorkspaceId(apiContext)
    const response = await apiContext.get(
      `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
    )
    const lists = getObjectsByType((await response.json()).objects, 'taskList')
    expect(lists.map((l) => l.name)).toContain('Offline Retry List')
  })

  test('[SYNC-G-601] rolls back the optimistic change when the replay is permanently rejected, and keeps the report until dismissed', async ({
    page,
    playwright,
  }) => {
    apiContext = await newApiContext(playwright)
    const { token } = await getTestSession(
      apiContext,
      `offline-queue-rollback-${crypto.randomUUID()}@example.com`,
      'Queue Rollback User'
    )
    await setupAuthenticatedPage(page, token)

    await queueTaskListCreate(page, 'Doomed List')

    // Swap the network failure for a permanent server rejection. Register
    // the 422 route BEFORE unrouting the blanket abort — routes match
    // last-registered-first, so there is no gap in which the armed retry
    // could slip through and create the list successfully.
    await page.route('**/api/task-lists', (route) =>
      route.request().method() === 'GET'
        ? route.fallback()
        : route.fulfill({
            status: 422,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Validation failed' }),
          })
    )
    await page.unroute('**/api/**')

    // The replay's 422 undoes the optimistic card and says what was lost.
    await expect(
      page.getByText(/Your task list .*change couldn't be saved/)
    ).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('main').getByText('Doomed List')).toBeHidden()

    // The failure stays listed, with its reason, until it is dismissed
    const pill = page.getByTestId('pending-changes-pill')
    await expect(pill).toHaveText(/1 change couldn't be saved/)
    await pill.click()
    const panel = page.getByTestId('sync-status-panel')
    await expect(panel).toContainText('Validation failed')
    await panel.getByTestId('dismiss-rejection').click()
    await expect(pill).toBeHidden()

    await page.unroute('**/api/task-lists')
  })

  test('[SYNC-G-601] a refused change goes again from the sync panel', async ({
    page,
    playwright,
  }) => {
    apiContext = await newApiContext(playwright)
    const { token } = await getTestSession(
      apiContext,
      `offline-queue-try-again-${crypto.randomUUID()}@example.com`,
      'Queue Try Again User'
    )
    await setupAuthenticatedPage(page, token)

    await queueTaskListCreate(page, 'Second Chance List')
    await page.route('**/api/task-lists', (route) => {
      if (route.request().method() === 'GET') {
        return route.fallback()
      } else {
        return route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Validation failed' }),
        })
      }
    })
    await page.unroute('**/api/**')
    const pill = page.getByTestId('pending-changes-pill')
    await expect(pill).toHaveText(/1 change couldn't be saved/, {
      timeout: 20_000,
    })

    await page.unroute('**/api/task-lists')
    await pill.click()
    await page
      .getByTestId('sync-status-panel')
      .getByTestId('retry-rejection')
      .click()

    await expect(pill).toBeHidden()
    const workspaceId = await getWorkspaceId(apiContext)
    const response = await apiContext.get(
      `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
    )
    const lists = getObjectsByType((await response.json()).objects, 'taskList')
    expect(lists.map((l) => l.name)).toContain('Second Chance List')
  })
})
