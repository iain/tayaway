import { test, expect, APIRequestContext } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  setupAuthenticatedPage,
  getWorkspaceId,
  addMemberToWorkspace,
  addTaskItem,
  createTaskList,
  newApiContext,
  switchToWorkspace,
} from '../helpers'

const RUN_TAG = Date.now().toString(36)
const USER_EMAIL = `e2e-ws-urls-${RUN_TAG}@example.com`
const OTHER_EMAIL = `e2e-ws-urls-other-${RUN_TAG}@example.com`
const OTHER_NAME = `Other Owner ${RUN_TAG}`
const STRANGER_EMAIL = `e2e-ws-urls-stranger-${RUN_TAG}@example.com`

// Workspace pages name their workspace in the address, so a link to one
// opens that workspace, and the address follows the switcher
test.describe('Workspace pages in the address', () => {
  let userContext: APIRequestContext
  let otherContext: APIRequestContext
  let strangerContext: APIRequestContext
  let sessionToken: string
  let workspaceA: string
  let workspaceB: string
  let strangersWorkspace: string

  test.beforeAll(async ({ playwright }) => {
    userContext = await newApiContext(playwright)
    sessionToken = (await getTestSession(userContext, USER_EMAIL, 'User'))
      .token
    workspaceA = await getWorkspaceId(userContext)

    otherContext = await newApiContext(playwright)
    await getTestSession(otherContext, OTHER_EMAIL, OTHER_NAME)
    workspaceB = await getWorkspaceId(otherContext)
    await addMemberToWorkspace(otherContext, workspaceB, USER_EMAIL)

    strangerContext = await newApiContext(playwright)
    await getTestSession(strangerContext, STRANGER_EMAIL, 'Stranger')
    strangersWorkspace = await getWorkspaceId(strangerContext)

    await userContext.put(`${API_BASE}/api/test/workspace`, {
      data: { workspace_id: workspaceA, name: `Alpha-${RUN_TAG}` },
    })
    await otherContext.put(`${API_BASE}/api/test/workspace`, {
      data: { workspace_id: workspaceB, name: `Beta-${RUN_TAG}` },
    })
  })

  test.afterAll(async () => {
    await userContext?.dispose()
    await otherContext?.dispose()
    await strangerContext?.dispose()
  })

  // Follows a link inside the running app, as a notification does
  async function followLink(page: import('@playwright/test').Page, to: string) {
    await page.evaluate((path) => {
      window.history.pushState(null, '', path)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, to)
  }

  test('the old Members and Settle up addresses go to the current workspace', async ({
    page,
  }) => {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/members')
    await expect(page).toHaveURL(`/workspaces/${workspaceA}/members`, {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page.getByTestId('page-title')).toContainText('Members')

    await page.goto('/settle-up')
    await expect(page).toHaveURL(`/workspaces/${workspaceA}/settle-up`, {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page.getByTestId('page-title')).toContainText('Settle up')
    await expect(page).toHaveTitle(`Settle up - Alpha-${RUN_TAG}`)
  })

  test('the nav links to the current workspace', async ({ page }) => {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/')
    await expect(
      page.getByRole('link', { name: 'Members' }).first()
    ).toHaveAttribute('href', `/workspaces/${workspaceA}/members`, {
      timeout: PAGE_LOAD_TIMEOUT,
    })
  })

  test("a link to another workspace's Members opens that workspace", async ({
    page,
  }) => {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto('/')
    await expect(page.getByTestId('page-title').first()).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })

    await page.goto(`/workspaces/${workspaceB}/members`)
    await expect(page.getByText(OTHER_NAME)).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page).toHaveURL(`/workspaces/${workspaceB}/members`)
  })

  test('switching workspace on Members moves the address along', async ({
    page,
  }) => {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/workspaces/${workspaceA}/members`)
    await expect(page.getByTestId('page-title')).toContainText('Members', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page.getByText(OTHER_NAME)).toBeHidden()

    await switchToWorkspace(page, workspaceB)
    await expect(page).toHaveURL(`/workspaces/${workspaceB}/members`)
    await expect(page.getByText(OTHER_NAME)).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })

    await page.goBack()
    await expect(page).toHaveURL(`/workspaces/${workspaceA}/members`)
    await expect(page.getByText(OTHER_NAME)).toBeHidden({
      timeout: PAGE_LOAD_TIMEOUT,
    })
  })

  // Payment notifications link this way, so an app not updated yet opens it too
  test('an old address can name its workspace', async ({ page }) => {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/workspaces/${workspaceA}/members`)
    await expect(page.getByTestId('page-title')).toContainText('Members', {
      timeout: PAGE_LOAD_TIMEOUT,
    })

    await page.goto(`/settle-up?workspace=${workspaceB}`)
    await expect(page).toHaveURL(`/workspaces/${workspaceB}/settle-up`, {
      timeout: PAGE_LOAD_TIMEOUT,
    })
  })

  // The task page reacts to a switch by closing its task, which used to
  // cancel the way to the linked page
  test('a link to another workspace opens it from an open task', async ({
    page,
  }) => {
    const list = await createTaskList(userContext, workspaceA, 'Groceries')
    const task = await addTaskItem(userContext, list, 'Milk')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceA}&task=${task}`)
    await expect(page.getByTestId('task-sheet')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await followLink(page, `/workspaces/${workspaceB}/settle-up`)

    await expect(page).toHaveURL(`/workspaces/${workspaceB}/settle-up`)
    await expect(page.getByTestId('page-title')).toContainText('Settle up')
  })

  test('someone in no workspace can create one from there', async ({
    page,
    playwright,
  }) => {
    const email = `e2e-ws-urls-none-${RUN_TAG}@example.com`
    const context = await newApiContext(playwright)
    const { token } = await getTestSession(context, email, 'Nobody')
    const only = await getWorkspaceId(context)
    await context.post(`${API_BASE}/api/test/remove-member`, {
      data: { workspace_id: only, email },
    })

    await setupAuthenticatedPage(page, token)
    await page.goto(`/workspaces/${only}/settle-up`)
    await expect(page.getByText('No workspace')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page).toHaveTitle('Settle up')

    await page.goto('/members')
    await expect(page.getByText('No workspace')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(page).toHaveTitle('Members')

    await page.getByRole('button', { name: 'Create a workspace' }).click()
    await page.getByLabel('Name').fill('Fresh start')
    await page.getByLabel('Name').press('Enter')
    await expect(page).toHaveURL(/\/workspaces\/[^/]+\/members$/)
    await expect(page.getByTestId('members-list')).toContainText('Nobody')
    await context.dispose()
  })

  test("a workspace you're not in gives you your own", async ({ page }) => {
    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/workspaces/${strangersWorkspace}/settle-up`)
    await expect(page).toHaveURL(
      new RegExp(`/workspaces/(${workspaceA}|${workspaceB})/settle-up$`),
      { timeout: PAGE_LOAD_TIMEOUT }
    )
    await expect(page.getByTestId('page-title')).toContainText('Settle up')
  })
})
