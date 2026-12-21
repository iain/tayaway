import { test, expect, APIRequestContext } from '@playwright/test'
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

const TEST_EMAIL = 'e2e-tasks-notes@example.com'
const TEST_NAME = 'E2E Notes User'

test.describe('Task notes and the task sheet', () => {
  let apiContext: APIRequestContext
  let sessionToken: string
  let workspaceId: string

  test.beforeAll(async ({ playwright }) => {
    apiContext = await newApiContext(playwright)
    const { token } = await getTestSession(apiContext, TEST_EMAIL, TEST_NAME)
    sessionToken = token
    const response = await apiContext.get(`${API_BASE}/api/workspaces`)
    workspaceId = getObjectByType(
      (await response.json()).objects,
      'workspace'
    )!.id
  })

  test.afterAll(async () => {
    await apiContext.dispose()
  })

  test('a note written in the task sheet stays, and the row says it has one', async ({
    page,
  }) => {
    const listName = `Notes ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Milk')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
    const row = card.getByTestId('task-item-row').filter({ hasText: 'Milk' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(row.getByTestId('task-item-note')).toHaveCount(0)

    await row.getByTestId('task-item-content').click()
    const sheet = page.getByTestId('task-sheet')
    await expect(sheet).toBeVisible()
    await expect(page).toHaveURL(/[?&]task=/)
    await sheet.getByLabel('Note').fill('The oat one, not the soy')
    await sheet.getByRole('button', { name: 'Close' }).click()

    await expect(sheet).toBeHidden()
    await expect(page).not.toHaveURL(/[?&]task=/)
    await expect(row.getByTestId('task-item-note')).toBeVisible()

    await page.reload()
    await expect(row.getByTestId('task-item-note')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await row.getByTestId('task-item-content').click()
    await expect(sheet.getByLabel('Note')).toHaveValue(
      'The oat one, not the soy'
    )
  })

  test('the sheet opens from its link, renames the task and closes with Back', async ({
    page,
  }) => {
    const listName = `Sheet ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    const itemId = await addTaskItem(apiContext, listId, 'Bread')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page
      .getByTestId('task-list-card')
      .filter({ hasText: listName })
    await expect(card).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await page.goto(`/tasks?workspace=${workspaceId}&task=${itemId}`)

    const sheet = page.getByTestId('task-sheet')
    await expect(sheet).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(sheet.getByLabel('Title')).toHaveValue('Bread')
    await sheet.getByLabel('Title').fill('Sourdough')
    await sheet.getByLabel('Title').press('Enter')
    await expect(
      card.getByTestId('task-item-row').filter({ hasText: 'Sourdough' })
    ).toBeVisible()

    await page.goBack()
    await expect(sheet).toBeHidden()
  })

  test('closing the sheet puts the keyboard back on its row, and keeps a filter set meanwhile', async ({ page }) => {
    const listName = `Focus ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Milk')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    const row = card.getByTestId('task-item-row').filter({ hasText: 'Milk' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    await row.getByTestId('task-item-open').click()
    const sheet = page.getByTestId('task-sheet')
    await expect(sheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(row.getByTestId('task-item-open')).toBeFocused()

    await row.getByTestId('task-item-open').click()
    await expect(sheet).toBeVisible()
    await page.getByRole('button', { name: 'Assigned to me' }).click()
    await expect(page).toHaveURL(/assigned=me/)
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(/assigned=me/)
    await expect(page).not.toHaveURL(/[?&]task=/)
  })

  test('a link to a task that is gone says so, and leaves no empty panel', async ({ page }) => {
    const listName = `Gone ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Keep')
    const goneId = await addTaskItem(apiContext, listId, 'Gone')
    await apiContext.delete(`${API_BASE}/api/task-lists/${listId}/items/${goneId}`)

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}&task=${goneId}`)

    await expect(page.getByText('That task isn’t here any more.')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(page).not.toHaveURL(/[?&]task=/)
    await expect(page.getByTestId('task-sheet')).toHaveCount(0)
  })
})
