import { test, expect, APIRequestContext } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  setupAuthenticatedPage,
  getWorkspaceId,
  addMemberToWorkspace,
  newApiContext,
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

  async function switchTo(page: import('@playwright/test').Page, id: string) {
    await page.getByTestId('workspace-switcher-trigger').first().click()
    await page
      .locator(
        `[data-testid="workspace-switcher-option"][data-workspace-id="${id}"]`
      )
      .first()
      .click()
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

    await switchTo(page, workspaceB)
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
