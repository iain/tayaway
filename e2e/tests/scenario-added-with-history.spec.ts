import type { Browser, Page } from '@playwright/test'
import { type Impairment, impair, test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  pageLoadTimeout(),
  addMemberToWorkspace,
  addTaskItem,
  createDatedEvent,
  createTaskList,
  getTestSession,
  newApiContext,
  offsetDate,
  setupAuthenticatedPage,
} from '../helpers'
import { listItem, storedText } from '../scenarios'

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

// Switches to the workspace once it shows up, then checks what it holds
async function seesTheHistory(page: Page, workspaceId: string, eventId: string): Promise<void> {
  const option = page.locator(`[data-testid="workspace-switcher-option"][data-workspace-id="${workspaceId}"]`)
  await expect(async () => {
    await page.getByRole('button', { name: 'Switch workspace' }).click()
    await expect(option).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  await option.click()
  // Synced to the device, not only fetched by the pages that show it
  await expect.poll(() => storedText(page), { timeout: 30_000 }).toContain('Firewood')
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
    const laptop = await device(browser, carol.token, impairment, 1)
    const phone = await device(browser, carol.token, impairment, 2)
    await phone.context().setOffline(true)

    await addMemberToWorkspace(alice.api, workspaceId, carolEmail)

    await seesTheHistory(laptop, workspaceId, eventId)
    await phone.context().setOffline(false)
    await seesTheHistory(phone, workspaceId, eventId)

    await laptop.context().close()
    await phone.context().close()
    await carolApi.dispose()
  }
)
