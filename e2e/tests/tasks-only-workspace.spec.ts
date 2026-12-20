import { test, expect, type Page } from '@playwright/test'
import {
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'

// A workspace can be just a shared task list (doc/tasks/scope.md): with
// events switched off, nothing about event planning shows, and it opens on
// its lists. Switching events back on brings everything back.
const RUN_TAG = Date.now().toString(36)

async function signIn(
  page: Page,
  playwright: Parameters<typeof newApiContext>[0],
  email: string
) {
  const api = await newApiContext(playwright)
  const { token } = await getTestSession(api, email, 'Tasks Only User')
  await api.dispose()
  await setupAuthenticatedPage(page, token)
}

// Creates it through the dialog and returns the URL of its settings
async function createJustTasksWorkspace(
  page: Page,
  name: string
): Promise<string> {
  await page.goto('/settings')
  await page.getByTestId('settings-new-workspace').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('Just tasks').check()
  await page.getByTestId('create-workspace-button').click()
  await expect(dialog).toHaveCount(0, { timeout: PAGE_LOAD_TIMEOUT })
  // Creating switches to the new workspace
  await expect(
    page.getByRole('navigation').getByRole('link', { name })
  ).toBeVisible({
    timeout: PAGE_LOAD_TIMEOUT,
  })
  const id = await page.evaluate(() =>
    localStorage.getItem('current_workspace_id')
  )
  return `/settings/workspaces/${id}/general`
}

test.describe('Tasks-only workspace', () => {
  test('a just-tasks workspace shows only tasks and members', async ({
    page,
    playwright,
  }) => {
    await signIn(page, playwright, `e2e-tasks-only-${RUN_TAG}@example.com`)
    const settingsUrl = await createJustTasksWorkspace(
      page,
      `Groceries ${RUN_TAG}`
    )
    const nav = page.getByTestId('main-nav')

    await page.goto('/')
    await expect(page).toHaveURL(/\/tasks$/, { timeout: PAGE_LOAD_TIMEOUT })
    await expect(nav.getByRole('link')).toHaveText(['Tasks', 'Members'])

    // An old link into the events area lands on the lists instead
    await page.goto('/events')
    await expect(page).toHaveURL(/\/tasks$/, { timeout: PAGE_LOAD_TIMEOUT })

    await page.goto(settingsUrl)
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        response.url().includes('/api/workspaces/')
    )
    await page.getByLabel('Events', { exact: true }).check()
    await expect(page.getByLabel('Events', { exact: true })).toBeChecked()
    expect((await saved).status()).toBe(200)

    await page.goto('/')
    await expect(nav.getByRole('link')).toHaveText(
      ['Dashboard', 'Events', 'Tasks', 'Settle up', 'Members'],
      {
        timeout: PAGE_LOAD_TIMEOUT,
      }
    )
    await nav.getByRole('link', { name: 'Dashboard' }).click()
    await expect(page).toHaveURL(/\/$/)
  })

  test('the last area cannot be switched off', async ({ page, playwright }) => {
    await signIn(page, playwright, `e2e-tasks-only-last-${RUN_TAG}@example.com`)
    const settingsUrl = await createJustTasksWorkspace(page, `Last ${RUN_TAG}`)

    await page.goto(settingsUrl)
    await expect(page.getByLabel('Tasks', { exact: true })).toBeChecked({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page.getByLabel('Tasks', { exact: true })).toBeDisabled()
  })
})
