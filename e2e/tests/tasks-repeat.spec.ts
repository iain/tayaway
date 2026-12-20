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

const TEST_EMAIL = 'e2e-tasks-repeat@example.com'
const TEST_NAME = 'E2E Repeat User'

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

test.describe('Repeating tasks', () => {
  let apiContext: APIRequestContext
  let sessionToken: string
  let workspaceId: string
  let timeZone: string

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

  test('a daily task comes back for tomorrow once done today', async ({
    page,
  }) => {
    const listName = `Daily ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Water the plants')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    const rows = card
      .getByTestId('task-item-row')
      .filter({ hasText: 'Water the plants' })
    await expect(rows).toHaveCount(1, { timeout: PAGE_LOAD_TIMEOUT })

    const dialog = await openDueDialog(page, rows.first())
    await dialog.getByLabel('Date', { exact: true }).fill(civilDate(timeZone, 0))
    await dialog.getByLabel('Repeat').selectOption({ label: 'Daily' })
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(rows.first().getByTestId('task-item-repeat')).toBeVisible()

    await rows.first().getByRole('checkbox').check()

    const open = rows.filter({ has: page.getByRole('checkbox', { checked: false }) })
    const done = rows.filter({ has: page.getByRole('checkbox', { checked: true }) })
    await expect(open).toHaveCount(1)
    await expect(done).toHaveCount(1)
    await expect(open.getByTestId('task-item-due')).toHaveText('Tomorrow')
    await expect(open.getByTestId('task-item-repeat')).toBeVisible()
    await expect(done.getByTestId('task-item-repeat')).toHaveCount(0)

    // Saved, not just shown
    await page.reload()
    await expect(open.getByTestId('task-item-due')).toHaveText('Tomorrow', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(done).toHaveCount(1)
  })

  test('a custom repeat counts from when it was done', async ({ page }) => {
    const listName = `Custom ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Clean the gutters')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    const rows = card
      .getByTestId('task-item-row')
      .filter({ hasText: 'Clean the gutters' })
    await expect(rows).toHaveCount(1, { timeout: PAGE_LOAD_TIMEOUT })

    // Due a week ago, done today: the next one is two weeks from today
    let dialog = await openDueDialog(page, rows.first())
    await dialog.getByLabel('Date', { exact: true }).fill(civilDate(timeZone, -7))
    await dialog.getByLabel('Repeat').selectOption({ label: 'Custom…' })
    await dialog.getByLabel('Every').fill('2')
    await dialog.getByLabel('Unit').selectOption({ label: 'weeks' })
    await dialog.getByLabel('Count from').selectOption({ label: 'When it’s done' })
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    await rows.first().getByRole('checkbox').check()

    const open = rows.filter({ has: page.getByRole('checkbox', { checked: false }) })
    await expect(open).toHaveCount(1)
    dialog = await openDueDialog(page, open)
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(civilDate(timeZone, 14))
    await expect(dialog.getByLabel('Repeat')).toHaveValue('custom')
    await expect(dialog.getByLabel('Every')).toHaveValue('2')
  })

  test('moving an occurrence takes the series with it', async ({ page }) => {
    const listName = `Moved ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Put the bins out')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    const rows = card
      .getByTestId('task-item-row')
      .filter({ hasText: 'Put the bins out' })
    await expect(rows).toHaveCount(1, { timeout: PAGE_LOAD_TIMEOUT })

    let dialog = await openDueDialog(page, rows.first())
    await dialog.getByLabel('Date', { exact: true }).fill(civilDate(timeZone, 1))
    await dialog.getByLabel('Repeat').selectOption('weekly')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    // A day later this week: weekly now means that weekday
    dialog = await openDueDialog(page, rows.first())
    await expect(dialog.getByLabel('Repeat')).toHaveValue('weekly')
    await dialog.getByLabel('Date', { exact: true }).fill(civilDate(timeZone, 2))
    await expect(dialog.getByLabel('Repeat')).toHaveValue('weekly')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    await rows.first().getByRole('checkbox').check()

    const open = rows.filter({ has: page.getByRole('checkbox', { checked: false }) })
    await expect(open).toHaveCount(1)
    dialog = await openDueDialog(page, open)
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(civilDate(timeZone, 9))
    await expect(dialog.getByLabel('Repeat')).toHaveValue('weekly')
  })
})
