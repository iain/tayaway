import type { Browser, Page } from '@playwright/test'
import { type Impairment, impair, test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  addMemberToWorkspace,
  addTaskItem,
  createDatedEvent,
  createTaskList,
  getTestSession,
  newApiContext,
  offsetDate,
  setupAuthenticatedPage,
  switchToWorkspace,
} from '../helpers'
import { listItem, untilStored } from '../scenarios'

async function device(browser: Browser, token: string, impairment: Impairment | null, seed: number): Promise<Page> {
  const context = await browser.newContext()
  if (impairment) {
    await impair(context, impairment, seed)
  }
  const page = await context.newPage()
  await setupAuthenticatedPage(page, token)
  await page.goto('/')
  await expect(page.getByTestId('page-title')).toBeVisible({ timeout: pageLoadTimeout() })
  return page
}

async function hearsOfTheWorkspace(page: Page): Promise<void> {
  // Only there once the member has more than one workspace
  await expect(page.getByTestId('workspace-switcher-trigger').first()).toBeVisible({ timeout: 30_000 })
}

async function seesTheHistory(page: Page, workspaceId: string, eventId: string): Promise<void> {
  await hearsOfTheWorkspace(page)
  await switchToWorkspace(page, workspaceId)
  // Synced to the device, not only fetched by the pages that show it
  await untilStored(page, 'Firewood', { timeout: 30_000 })
  await page.goto('/tasks')
  await expect(listItem(page, 'Camping', 'Tent')).toBeVisible({ timeout: pageLoadTimeout() })
  await page.goto(`/events/${eventId}/expenses`)
  await expect(page.getByTestId('expense-row').filter({ hasText: 'Firewood' })).toBeVisible({
    timeout: pageLoadTimeout(),
  })
}

test(
  '[SYNC-S-019] added to a workspace with history: all of it reaches every device, including one offline when it happened',
  { tag: ['@SYNC-G-704', '@SYNC-G-705'] },
  async ({ twoClients, browser, playwright, impairment }, testInfo) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')
    const eventId = await createDatedEvent(alice.api, 'Lake weekend', offsetDate(10), offsetDate(12))
    const expense = await bob.api.post(`${API_BASE}/api/expenses`, {
      data: {
        event_id: eventId,
        description: 'Firewood',
        amount: 12,
        start_date: offsetDate(10),
        end_date: offsetDate(12),
        user_id: alice.userId,
      },
    })
    expect(expense.ok()).toBe(true)

    const carolApi = await newApiContext(playwright)
    const carolEmail = `carol-${testInfo.workerIndex}-${Date.now()}@example.com`
    const carol = await getTestSession(carolApi, carolEmail, 'Carol')
    const [laptop, phone] = await Promise.all([
      device(browser, carol.token, impairment, 1),
      device(browser, carol.token, impairment, 2),
    ])
    await phone.context().setOffline(true)

    await addMemberToWorkspace(alice.api, workspaceId, carolEmail)

    await hearsOfTheWorkspace(laptop)
    await phone.context().setOffline(false)
    await Promise.all([seesTheHistory(laptop, workspaceId, eventId), seesTheHistory(phone, workspaceId, eventId)])

    await laptop.context().close()
    await phone.context().close()
    await carolApi.dispose()
  }
)
