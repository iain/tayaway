import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  createTaskList,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'
import { listCard } from '../scenarios'

function uniqueEmail(name: string): string {
  return `${name}-elsewhere-${test.info().workerIndex}-${Date.now()}@example.com`
}

async function openTasks(page: Page, token: string, listName: string): Promise<void> {
  await setupAuthenticatedPage(page, token)
  await page.goto('/tasks')
  await expect(listCard(page, listName)).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
}

async function addItem(page: Page, listName: string, content: string): Promise<void> {
  const input = listCard(page, listName).getByPlaceholder('Add a task…')
  await input.fill(content)
  await input.press('Enter')
}

async function expectOnServer(api: APIRequestContext, workspaceId: string, content: string): Promise<void> {
  await expect
    .poll(async () => (await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)).text(), {
      timeout: 15_000,
    })
    .toContain(content)
}

test(
  'a tab left on the login page syncs again once the user signed in from another tab',
  { tag: ['@SYNC-G-115'] },
  async ({ context, playwright }) => {
    test.slow()
    const api = await newApiContext(playwright)
    const email = uniqueEmail('alice')
    const { token } = await getTestSession(api, email, 'Alice')
    const workspaceId = await getWorkspaceId(api)
    await createTaskList(api, workspaceId, 'Groceries')
    const first = await context.newPage()
    await openTasks(first, token, 'Groceries')

    // Alice ends her other sessions from a laptop, this browser's included
    const laptop = await newApiContext(playwright)
    await getTestSession(laptop, email, 'Alice')
    expect((await laptop.delete(`${API_BASE}/api/auth/sessions`)).ok()).toBe(true)
    await expect(first).toHaveURL(/\/login/, { timeout: 45_000 })

    const signedIn = await getTestSession(laptop, email, 'Alice')
    const second = await context.newPage()
    await openTasks(second, signedIn.token, 'Groceries')
    await second.close()

    await first.goBack()

    await expect(listCard(first, 'Groceries')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await createTaskList(laptop, workspaceId, 'Made on the laptop')
    await expect(listCard(first, 'Made on the laptop')).toBeVisible({ timeout: 15_000 })
    await addItem(first, 'Groceries', 'Milk')
    await expectOnServer(laptop, workspaceId, 'Milk')

    await api.dispose()
    await laptop.dispose()
  }
)

test(
  "a start that finds another user signed in leaves the previous user's data behind",
  { tag: ['@SYNC-G-106'] },
  async ({ page, playwright }) => {
    test.slow()
    const aliceApi = await newApiContext(playwright)
    const partnerApi = await newApiContext(playwright)
    const alice = await getTestSession(aliceApi, uniqueEmail('alice'), 'Alice')
    const partner = await getTestSession(partnerApi, uniqueEmail('partner'), 'Partner')
    const aliceWorkspaceId = await getWorkspaceId(aliceApi)
    const partnerWorkspaceId = await getWorkspaceId(partnerApi)
    await createTaskList(aliceApi, aliceWorkspaceId, 'Alice groceries')
    await createTaskList(partnerApi, partnerWorkspaceId, 'Partner chores')
    await openTasks(page, alice.token, 'Alice groceries')
    await addItem(page, 'Alice groceries', 'Milk')
    await expectOnServer(aliceApi, aliceWorkspaceId, 'Milk')

    // The partner's sign-in set the cookie but got no further
    await setupAuthenticatedPage(page, partner.token)
    await page.reload()

    await expect(listCard(page, 'Partner chores')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(listCard(page, 'Alice groceries')).toHaveCount(0)
    await addItem(page, 'Partner chores', 'Dishes')
    await expectOnServer(partnerApi, partnerWorkspaceId, 'Dishes')

    await aliceApi.dispose()
    await partnerApi.dispose()
  }
)
