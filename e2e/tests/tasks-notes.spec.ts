import { test, expect, APIRequestContext } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getObjectByType,
  getTestSession,
  setupAuthenticatedPage,
  createTaskList,
  addTaskItem,
  addMemberToWorkspace,
  getWorkspaceId,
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
    await sheet.getByLabel('Note', { exact: true }).fill('The oat one, not the soy')
    await sheet.getByRole('button', { name: 'Close' }).click()

    await expect(sheet).toBeHidden()
    await expect(page).not.toHaveURL(/[?&]task=/)
    await expect(row.getByTestId('task-item-note')).toBeVisible()

    await page.reload()
    await expect(row.getByTestId('task-item-note')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await row.getByTestId('task-item-content').click()
    await expect(sheet.getByLabel('Note', { exact: true })).toHaveValue(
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

  test('a link to a task the cache has not heard of yet opens it once the server catches up', async ({ page }) => {
    const listName = `Late ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'Known')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    await expect(card.getByText('Known')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    // Cached with its cursor, so the next start counts as loaded at once
    await expect
      .poll(() =>
        page.evaluate(async (scope) => {
          const name = (await indexedDB.databases())
            .map((db) => db.name)
            .find((dbName) => dbName?.endsWith('-pool-cache'))
          if (!name) return false
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open(name)
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          })
          const entry = await new Promise((resolve) => {
            const request = db.transaction('meta').objectStore('meta').get(`cursor:${scope}`)
            request.onsuccess = () => resolve(request.result)
          })
          db.close()
          return entry !== undefined
        }, `workspace:${workspaceId}`)
      )
      .toBe(true)

    // A partner adds a task and sends its link; the server answers late
    const lateId = await addTaskItem(apiContext, listId, 'Made since')
    await page.routeWebSocket(/\/ws/, (client) => {
      const early: (string | Buffer)[] = []
      let server: ReturnType<typeof client.connectToServer> | null = null
      client.onMessage((message) => {
        if (server) {
          server.send(message)
        } else {
          early.push(message)
        }
      })
      setTimeout(() => {
        server = client.connectToServer()
        server.onMessage((message) => client.send(message))
        server.onClose((code, reason) => client.close({ code, reason }))
        client.onClose((code, reason) => server?.close({ code, reason }))
        for (const message of early) server.send(message)
      }, 2000)
    })
    await page.goto(`/tasks?workspace=${workspaceId}&task=${lateId}`)

    const sheet = page.getByTestId('task-sheet')
    await expect(sheet.getByLabel('Title')).toHaveValue('Made since', { timeout: PAGE_LOAD_TIMEOUT })
    expect(await page.getByText('That task isn’t here any more.').count()).toBe(0)
  })

  test('switching workspace with a task open closes it without calling it deleted', async ({ page, playwright }) => {
    const ownerContext = await newApiContext(playwright)
    await getTestSession(ownerContext, `e2e-notes-owner-${crypto.randomUUID()}@example.com`, 'Other Owner')
    const otherWorkspace = await getWorkspaceId(ownerContext)
    await addMemberToWorkspace(ownerContext, otherWorkspace, TEST_EMAIL)
    await ownerContext.dispose()

    const listName = `Switch ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    const itemId = await addTaskItem(apiContext, listId, 'Left behind')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}&task=${itemId}`)
    const sheet = page.getByTestId('task-sheet')
    await expect(sheet.getByLabel('Title')).toHaveValue('Left behind', { timeout: PAGE_LOAD_TIMEOUT })

    await page.getByTestId('workspace-switcher-trigger').first().click()
    await page
      .locator(`[data-testid="workspace-switcher-option"][data-workspace-id="${otherWorkspace}"]`)
      .first()
      .click()

    // The other workspace has no lists: once it shows, any notice is up
    await expect(page.getByText('No task lists yet')).toBeVisible()
    await expect(sheet).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&]task=/)
    // Counted now: a retried count would wait for a notice to fade
    expect(await page.getByText('This task was deleted.').count()).toBe(0)
    expect(await page.getByText('That task isn’t here any more.').count()).toBe(0)
  })

  test('the list name in the sheet shows the task in its list', async ({ page }) => {
    const listName = `Shown ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    await addTaskItem(apiContext, listId, 'First')
    const itemId = await addTaskItem(apiContext, listId, 'Second')

    await setupAuthenticatedPage(page, sessionToken)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/tasks?workspace=${workspaceId}&task=${itemId}`)
    const sheet = page.getByTestId('task-sheet')
    const row = page.getByTestId('task-list-card').filter({ hasText: listName })
      .getByTestId('task-item-row').filter({ hasText: 'Second' })

    // Beside the lists, the sheet stays open and the row is brought to you
    await sheet.getByRole('button', { name: `Show in ${listName}` }).click({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(row).toHaveAttribute('data-highlighted', 'true')
    await expect(row.getByTestId('task-item-open')).toBeFocused()
    await expect(sheet).toBeVisible()

    // On a phone, where the sheet covers the lists, it gives way to it
    await page.setViewportSize({ width: 390, height: 844 })
    await sheet.getByRole('button', { name: `Show in ${listName}` }).click()
    await expect(sheet).toBeHidden()
    await expect(row.getByTestId('task-item-open')).toBeFocused()
  })

  test('the list name shows the task when its list is collapsed or filtered', async ({ page }) => {
    const listName = `Hidden ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    const itemId = await addTaskItem(apiContext, listId, 'Nobody’s')

    await setupAuthenticatedPage(page, sessionToken)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/tasks?workspace=${workspaceId}`)
    const card = page.getByTestId('task-list-card').filter({ hasText: listName })
    const row = card.getByTestId('task-item-row').filter({ hasText: 'Nobody’s' })
    await expect(row).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await card.getByTestId('collapse-list-button').click()
    await expect(row).toBeHidden()

    // Unassigned, so "Assigned to me" hides it too
    await page.goto(`/tasks?workspace=${workspaceId}&assigned=me&task=${itemId}`)
    const sheet = page.getByTestId('task-sheet')
    await sheet.getByRole('button', { name: `Show in ${listName}` }).click({ timeout: PAGE_LOAD_TIMEOUT })

    await expect(row.getByTestId('task-item-open')).toBeFocused()
    await expect(page.getByTestId('assigned-to-me-toggle')).toHaveAttribute('aria-pressed', 'false')
  })

  test('a note the server turned down says why, and Retry saves it', async ({ page }) => {
    const listName = `Refused ${crypto.randomUUID()}`
    const listId = await createTaskList(apiContext, workspaceId, listName)
    const itemId = await addTaskItem(apiContext, listId, 'Milk')

    await setupAuthenticatedPage(page, sessionToken)
    await page.goto(`/tasks?workspace=${workspaceId}&task=${itemId}`)
    const sheet = page.getByTestId('task-sheet')
    const note = sheet.getByLabel('Note', { exact: true })
    await expect(note).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    await page.route(`**/api/task-lists/${listId}/items/${itemId}`, (route) => {
      if (route.request().method() === 'PUT') {
        return route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Note says no' }),
        })
      } else {
        return route.fallback()
      }
    })
    await note.fill('The oat one')
    await sheet.getByLabel('Title').focus()

    const failure = sheet.getByTestId('task-sheet-failure')
    await expect(failure).toContainText('Your note wasn’t saved: Note says no')

    await page.unroute(`**/api/task-lists/${listId}/items/${itemId}`)
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/items/${itemId}`) && response.request().method() === 'PUT'
    )
    await failure.getByRole('button', { name: 'Retry' }).click()
    expect((await saved).status()).toBe(200)
    await expect(failure).toBeHidden()

    await page.reload()
    await expect(sheet.getByLabel('Note', { exact: true })).toHaveValue('The oat one', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
  })
})
