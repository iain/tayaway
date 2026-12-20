import { test, expect, APIRequestContext, Locator, Page } from '@playwright/test'
import {
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  getWorkspaceId,
  setupAuthenticatedPage,
  createTaskList,
  addTaskItem,
  addMemberToWorkspace,
  newApiContext,
} from '../helpers'

const OWNER_EMAIL = 'e2e-tasks-assignee-owner@example.com'
const OWNER_NAME = 'E2E Assignee Owner'
const PARTNER_EMAIL = 'e2e-tasks-assignee-partner@example.com'
const PARTNER_NAME = 'E2E Assignee Partner'

function taskRow(page: Page, listName: string, content: string): Locator {
  return page
    .getByTestId('task-list-card')
    .filter({ hasText: listName })
    .getByTestId('task-item-row')
    .filter({ hasText: content })
}

async function openAssignDialog(page: Page, row: Locator) {
  await row.getByTestId('item-menu-button').click()
  await page.getByRole('menuitem', { name: 'Assign to…' }).click()
  const dialog = page.getByTestId('task-sheet').getByTestId('task-assignee-chooser')
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('Assigning tasks', () => {
  let ownerContext: APIRequestContext
  let ownerToken: string
  let partnerToken: string
  let workspaceId: string

  test.beforeAll(async ({ playwright }) => {
    ownerContext = await newApiContext(playwright)
    ownerToken = (await getTestSession(ownerContext, OWNER_EMAIL, OWNER_NAME))
      .token
    workspaceId = await getWorkspaceId(ownerContext)

    const partnerContext = await newApiContext(playwright)
    partnerToken = (
      await getTestSession(partnerContext, PARTNER_EMAIL, PARTNER_NAME)
    ).token
    await partnerContext.dispose()
    await addMemberToWorkspace(ownerContext, workspaceId, PARTNER_EMAIL)
  })

  test.afterAll(async () => {
    await ownerContext.dispose()
  })

  test('assign a task to a partner, who sees it and completes it', async ({
    page,
    browser,
  }) => {
    const listName = `Assign ${crypto.randomUUID()}`
    const listId = await createTaskList(ownerContext, workspaceId, listName)
    await addTaskItem(ownerContext, listId, 'Buy milk')
    await addTaskItem(ownerContext, listId, 'Call the plumber')

    await setupAuthenticatedPage(page, ownerToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const row = taskRow(page, listName, 'Buy milk')
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(row.getByTestId('task-item-assignee')).toHaveCount(0)

    const dialog = await openAssignDialog(page, row)
    await dialog.getByRole('button', { name: PARTNER_NAME }).click()
    await expect(dialog).toBeHidden()
    await expect(row.getByTestId('task-item-assignee')).toHaveText(
      PARTNER_NAME
    )

    // The partner sees it, and only their own tasks with the filter on
    const partnerContext = await browser.newContext()
    const partnerPage = await partnerContext.newPage()
    await setupAuthenticatedPage(partnerPage, partnerToken)
    await partnerPage.goto(`/tasks?workspace=${workspaceId}`)
    const partnerRow = taskRow(partnerPage, listName, 'Buy milk')
    await expect(partnerRow.getByTestId('task-item-assignee')).toHaveText(
      'You',
      { timeout: PAGE_LOAD_TIMEOUT }
    )

    await partnerPage.getByRole('button', { name: 'Assigned to me' }).click()
    await expect(partnerRow).toBeVisible()
    await expect(
      taskRow(partnerPage, listName, 'Call the plumber')
    ).toHaveCount(0)

    await partnerRow.getByRole('checkbox').check()

    // The owner sees who did it
    await expect(row.getByRole('checkbox')).toBeChecked()
    await row.getByTestId('item-menu-button').click()
    await expect(page.getByTestId('action-menu-meta').getByText(`Completed by ${PARTNER_NAME}`)).toBeVisible()

    // Unassigning takes it off the partner's list
    await page.getByRole('menuitem', { name: 'Assign to…' }).click()
    await page
      .getByTestId('task-assignee-chooser')
      .getByRole('button', { name: 'Nobody' })
      .click()
    await expect(row.getByTestId('task-item-assignee')).toHaveCount(0)
    await expect(partnerRow).toHaveCount(0)

    await partnerContext.close()
  })

  test('a task added while showing your tasks is yours', async ({ page }) => {
    const listName = `Mine ${crypto.randomUUID()}`
    await createTaskList(ownerContext, workspaceId, listName)

    await setupAuthenticatedPage(page, ownerToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    await expect(card).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    await page.getByRole('button', { name: 'Assigned to me' }).click()
    // A list with nothing of yours stays, so you can add to it
    await expect(card).toBeVisible()
    await card.getByPlaceholder('Add an item...').fill('Water the plants')
    await card.getByPlaceholder('Add an item...').press('Enter')

    const row = taskRow(page, listName, 'Water the plants')
    await expect(row.getByTestId('task-item-assignee')).toHaveText('You')

    await page.reload()
    await expect(row.getByTestId('task-item-assignee')).toHaveText('You', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
  })
})
