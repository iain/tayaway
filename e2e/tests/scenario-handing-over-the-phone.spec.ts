import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  pageLoadTimeout(),
  addTaskItem,
  createTaskList,
  getObjectsByType,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'

type TaskItem = { content: string; completedAt: string | null }

function shoppingList(page: Page) {
  return page.getByTestId('task-list-card').filter({ hasText: 'Shopping' })
}

function item(page: Page, content: string) {
  return shoppingList(page)
    .getByTestId('task-item-row')
    .filter({ hasText: content })
}

async function addItem(page: Page, content: string): Promise<void> {
  const input = shoppingList(page).getByPlaceholder('Add an item...')
  await input.fill(content)
  await input.press('Enter')
  await expect(item(page, content)).toBeVisible()
}

async function signOut(page: Page): Promise<void> {
  await page.getByTestId('user-menu-button').click()
  await page.getByTestId('log-out-button').click()
}

async function itemsOnServer(
  api: APIRequestContext,
  workspaceId: string
): Promise<TaskItem[]> {
  const response = await api.get(
    `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
  )
  expect(response.ok()).toBe(true)
  const body = await response.json()
  return getObjectsByType(body.objects, 'taskItem') as unknown as TaskItem[]
}

// Every string the app stored on this device, from IndexedDB and localStorage
async function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const parts: string[] = [JSON.stringify({ ...localStorage })]
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      for (const store of db.objectStoreNames) {
        const records = await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        parts.push(JSON.stringify(records))
      }
      db.close()
    }
    return parts.join('\n')
  })
}

test(
  '[SYNC-S-021] handing over the phone: the unsent changes are warned about, never sent as the partner, and the partner sees none of them',
  { tag: ['@SYNC-G-103', '@SYNC-G-106'] },
  async ({ page, playwright }, testInfo) => {
    test.slow()
    const suffix = `${testInfo.workerIndex}-${Date.now()}`
    const aliceApi = await newApiContext(playwright)
    const partnerApi = await newApiContext(playwright)
    const aliceEmail = `alice-phone-${suffix}@example.com`
    const alice = await getTestSession(aliceApi, aliceEmail, 'Alice')
    const partner = await getTestSession(
      partnerApi,
      `partner-phone-${suffix}@example.com`,
      'Partner'
    )
    const workspaceId = await getWorkspaceId(aliceApi)
    const listId = await createTaskList(aliceApi, workspaceId, 'Shopping')
    await addTaskItem(aliceApi, listId, 'Milk')

    await setupAuthenticatedPage(page, alice.token)
    await page.goto('/tasks')
    await expect(item(page, 'Milk')).toBeVisible({ timeout: pageLoadTimeout() })
    await page.context().setOffline(true)
    await item(page, 'Milk').getByRole('checkbox').check()
    await addItem(page, 'Avocados')

    const asked: string[] = []
    const answers: ('keep' | 'discard')[] = []
    page.on('dialog', async (dialog) => {
      asked.push(dialog.message())
      if (answers.shift() === 'keep') {
        await dialog.dismiss()
      } else {
        await dialog.accept()
      }
    })

    // Asked first, Alice keeps her changes
    answers.push('keep')
    await signOut(page)
    await expect
      .poll(() => asked)
      .toEqual([expect.stringContaining("2 changes haven't been sent yet")])
    await expect(item(page, 'Avocados')).toBeVisible()

    // With no connection, the server can't end her session, so nothing goes
    answers.push('discard')
    await signOut(page)
    await expect(
      page.getByText("you're still signed in and nothing was deleted")
    ).toBeVisible()
    expect(asked).toHaveLength(2)
    await expect(page).toHaveURL(/\/tasks/)
    await expect(item(page, 'Avocados')).toBeVisible()

    // On a connection that lets her list's changes through no more than
    // before, she lets them go and hands the phone over
    await page.route('**/api/task-lists/**', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fallback()
      } else {
        await route.abort('internetdisconnected')
      }
    })
    await page.context().setOffline(false)
    // A lost sign-out leaves her signed in, as the app then says; she tries
    // again, as anyone would
    await expect(async () => {
      if (!page.url().includes('/login')) {
        answers.push('discard')
        await signOut(page)
      }
      await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })
    }).toPass({ timeout: 60_000 })
    expect(asked[2]).toContain("2 changes haven't been sent yet")
    await page.unrouteAll()

    await setupAuthenticatedPage(page, partner.token)
    await page.goto('/tasks')
    await expect(page.getByTestId('page-title')).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    await expect(
      page.getByTestId('task-list-card').filter({ hasText: 'Shopping' })
    ).toHaveCount(0)
    const stored = await storedText(page)
    expect(stored).not.toContain('Milk')
    expect(stored).not.toContain('Avocados')

    // Nothing of Alice's reached her list, under any account
    await page.reload()
    await expect(page.getByTestId('page-title')).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    // The phone's sign-out ended the session Alice's API context shared
    const laptop = await newApiContext(playwright)
    await getTestSession(laptop, aliceEmail, 'Alice')
    const items = await itemsOnServer(laptop, workspaceId)
    expect(items.map((each) => [each.content, each.completedAt])).toEqual([
      ['Milk', null],
    ])

    await laptop.dispose()
    await aliceApi.dispose()
    await partnerApi.dispose()
  }
)
