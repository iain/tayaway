import {
  test,
  expect,
  APIRequestContext,
  Locator,
  Page,
} from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getObjectByType,
  getTestSession,
  setupAuthenticatedPage,
  createTaskList,
  addTaskItem,
  newApiContext,
} from '../helpers'

const TEST_EMAIL = 'e2e-tasks-due@example.com'
const TEST_NAME = 'E2E Due Dates User'

// "YYYY-MM-DD" in the workspace's zone, `days` from today
function civilDate(timeZone: string, days: number): string {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date)
}

async function openDueDialog(page: Page, row: Locator) {
  await row.getByTestId('item-menu-button').click()
  await page.getByRole('menuitem', { name: 'Schedule…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Schedule' })
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('Due dates on tasks', () => {
  let apiContext: APIRequestContext
  let sessionToken: string
  let workspaceId: string
  let timeZone: string
  const uid = Date.now()

  test.beforeAll(async ({ playwright }) => {
    apiContext = await newApiContext(playwright)
    const { token } = await getTestSession(apiContext, TEST_EMAIL, TEST_NAME)
    sessionToken = token
    const response = await apiContext.get(`${API_BASE}/api/workspaces`)
    const workspace = getObjectByType(
      (await response.json()).objects,
      'workspace'
    )
    workspaceId = workspace!.id
    timeZone = (workspace as unknown as { timezone: string }).timezone
  })

  test.afterAll(async () => {
    await apiContext.dispose()
  })

  test('set a due date, add a time, then remove it', async ({ page }) => {
    const listName = `Due ${uid}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Pay rent')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/tasks')
    const row = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
      .filter({ hasText: 'Pay rent' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(row.getByTestId('task-item-due')).toHaveCount(0)

    let dialog = await openDueDialog(page, row)
    await dialog.getByLabel('Date').fill(civilDate(timeZone, 1))
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(row.getByTestId('task-item-due')).toHaveText('Tomorrow')

    // It's saved, not just shown
    await page.reload()
    await expect(row.getByTestId('task-item-due')).toHaveText('Tomorrow', {
      timeout: PAGE_LOAD_TIMEOUT,
    })

    dialog = await openDueDialog(page, row)
    await dialog.getByLabel('Time').fill('09:30')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(row.getByTestId('task-item-due')).toHaveText(
      /^Tomorrow, 0?9:30/
    )

    dialog = await openDueDialog(page, row)
    await dialog.getByRole('button', { name: 'Remove due date' }).click()
    await expect(row.getByTestId('task-item-due')).toHaveCount(0)
  })

  test('a task past its due date shows as overdue until done', async ({
    page,
  }) => {
    const listName = `Overdue ${uid}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    const itemId = await addTaskItem(apiContext, listId, 'Renew passport')
    const update = await apiContext.put(
      `${API_BASE}/api/task-lists/${listId}/items/${itemId}`,
      {
        data: {
          due: `${civilDate(timeZone, -2)}T00:00:00`,
          show_without_time: true,
        },
      }
    )
    expect(update.ok()).toBeTruthy()

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/tasks')
    const row = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
      .filter({ hasText: 'Renew passport' })
    const due = row.getByTestId('task-item-due')
    await expect(due).toHaveAttribute('data-overdue', 'true', {
      timeout: PAGE_LOAD_TIMEOUT,
    })

    await row.getByRole('checkbox').check()
    await expect(due).not.toHaveAttribute('data-overdue', 'true')
  })
  test("the dialog's keys stay in the dialog", async ({ page }) => {
    const listName = `Due keys ${uid}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Water plants')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/tasks')
    const row = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
      .filter({ hasText: 'Water plants' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await row.hover()
    await expect(row).toHaveAttribute('data-highlighted', 'true')

    let dialog = await openDueDialog(page, row)
    await dialog.getByRole('button', { name: 'Cancel' }).focus()
    await page.keyboard.press('Backspace')
    await expect(row).toBeVisible()

    await page.keyboard.press('Space')
    await expect(dialog).toBeHidden()
    await expect(row.getByTestId('task-item-content')).not.toHaveAttribute(
      'data-completed',
      'true'
    )

    dialog = await openDueDialog(page, row)
    await expect(dialog).toBeVisible()
  })
  test('the dialog stays modal when its task moves', async ({ page }) => {
    const listName = `Due moves ${uid}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    const itemIds: Record<string, string> = {}
    for (const content of ['Alpha', 'Bravo', 'Charlie']) {
      itemIds[content] = await addTaskItem(apiContext, listId, content)
    }

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/tasks')
    const rows = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
    await expect(rows).toHaveCount(3, { timeout: PAGE_LOAD_TIMEOUT })
    const first = rows.first()
    const firstContent = (
      await first.getByTestId('task-item-content').innerText()
    ).trim()

    const dialog = await openDueDialog(page, first)
    // Someone else completes it, so it sinks below the others
    await apiContext.put(
      `${API_BASE}/api/task-lists/${listId}/items/${itemIds[firstContent]}`,
      {
        data: { completed: true },
      }
    )
    await expect(rows.last()).toContainText(firstContent)

    expect(await dialog.evaluate((el) => el.matches(':modal'))).toBe(true)
  })
})
