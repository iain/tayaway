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
  addMemberToWorkspace,
  newApiContext,
} from '../helpers'

const TEST_EMAIL = 'e2e-tasks-alerts@example.com'
const TEST_NAME = 'E2E Reminders User'
const PARTNER_EMAIL = 'e2e-tasks-alerts-partner@example.com'
const PARTNER_NAME = 'E2E Reminders Partner'

async function openDueDialog(page: Page, row: Locator) {
  await row.getByTestId('item-menu-button').click()
  await page.getByRole('menuitem', { name: 'Schedule…' }).click()
  // The menu opens the task sheet with its schedule unfolded
  const dialog = page.getByTestId('task-sheet').getByTestId('task-schedule-form')
  await expect(dialog).toBeVisible()
  return dialog
}

// Closing the sheet saves what's still waiting to
async function closeSheet(page: Page) {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('task-sheet')).toBeHidden()
}

test.describe('Reminders on tasks', () => {
  let apiContext: APIRequestContext
  let partnerContext: APIRequestContext
  let sessionToken: string
  let partnerToken: string
  let workspaceId: string
  const uid = Date.now()

  test.beforeAll(async ({ playwright }) => {
    apiContext = await newApiContext(playwright)
    const { token } = await getTestSession(apiContext, TEST_EMAIL, TEST_NAME)
    sessionToken = token
    const response = await apiContext.get(`${API_BASE}/api/workspaces`)
    workspaceId = getObjectByType((await response.json()).objects, 'workspace')!
      .id

    partnerContext = await newApiContext(playwright)
    const partner = await getTestSession(
      partnerContext,
      PARTNER_EMAIL,
      PARTNER_NAME
    )
    partnerToken = partner.token
    await addMemberToWorkspace(apiContext, workspaceId, PARTNER_EMAIL)
  })

  test.afterAll(async () => {
    await apiContext.dispose()
    await partnerContext.dispose()
  })

  test('set a reminder, keep it to yourself, then remove it', async ({
    page,
    browser,
  }) => {
    const listName = `Reminders ${uid}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Book the vet')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/tasks')
    const row = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
      .filter({ hasText: 'Book the vet' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    // A reminder needs a due date to be relative to
    let dialog = await openDueDialog(page, row)
    await expect(dialog.getByLabel('Remind me')).toHaveCount(0)
    await dialog.getByLabel('Date').fill('2020-06-14')
    await dialog.getByLabel('Time').fill('09:30')
    await dialog.getByLabel('Remind me').selectOption('15 minutes before')
    await expect(dialog.getByTestId('remind-hint')).toHaveText(
      "That's already past, so it won't go off"
    )
    await dialog.getByLabel('Date').fill('2030-06-14')
    await expect(dialog.getByTestId('remind-hint')).toContainText(
      /^Goes off .*09:15/
    )
    await closeSheet(page)
    await expect(row.getByTestId('task-item-alert')).toBeVisible()

    await page.reload()
    await expect(row.getByTestId('task-item-alert')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })

    // The partner sees the due date, not the reminder
    const partnerPage = await browser.newPage()
    await partnerPage.addInitScript((id) => {
      localStorage.setItem('current_workspace_id', id)
    }, workspaceId)
    await setupAuthenticatedPage(partnerPage, partnerToken)
    await partnerPage.goto('/tasks')
    const partnerRow = partnerPage
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
      .filter({ hasText: 'Book the vet' })
    await expect(partnerRow.getByTestId('task-item-due')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(partnerRow.getByTestId('task-item-alert')).toHaveCount(0)
    await partnerPage.close()

    dialog = await openDueDialog(page, row)
    await expect(dialog.getByLabel('Remind me')).toHaveValue('-PT15M')
    await dialog.getByLabel('Remind me').selectOption('No reminder')
    await closeSheet(page)
    await expect(row.getByTestId('task-item-alert')).toHaveCount(0)

    await page.reload()
    await expect(row.getByTestId('task-item-due')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(row.getByTestId('task-item-alert')).toHaveCount(0)
  })

  test('a due date without a time offers reminders at a time of day', async ({
    page,
  }) => {
    const listName = `Reminders all-day ${uid}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Bins out')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/tasks')
    const row = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
      .getByTestId('task-item-row')
      .filter({ hasText: 'Bins out' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    const dialog = await openDueDialog(page, row)
    await dialog.getByLabel('Date').fill('2030-06-14')
    await dialog.getByLabel('Remind me').selectOption('The day before, 9:00 AM')
    await closeSheet(page)
    await expect(row.getByTestId('task-item-alert')).toBeVisible()
  })
})
