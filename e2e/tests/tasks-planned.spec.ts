import { test, expect, APIRequestContext, Playwright } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getObjectByType,
  getTestSession,
  setupAuthenticatedPage,
  createTaskList,
  addTaskItem,
  newApiContext,
  civilDate,
} from '../helpers'

// A user of their own per test, so Planned shows only that test's tasks
async function freshUser(playwright: Playwright, name: string) {
  const api = await newApiContext(playwright)
  const email = `e2e-planned-${name}-${crypto.randomUUID()}@example.com`
  const { token, userId } = await getTestSession(api, email, 'Planned User')
  const response = await api.get(`${API_BASE}/api/workspaces`)
  const workspace = getObjectByType((await response.json()).objects, 'workspace')
  const timeZone = (workspace as unknown as { timezone: string }).timezone
  return { api, token, userId, workspaceId: workspace!.id, timeZone }
}

async function setDue(
  api: APIRequestContext,
  listId: string,
  itemId: string,
  due: string,
  showWithoutTime: boolean
) {
  const response = await api.put(
    `${API_BASE}/api/task-lists/${listId}/items/${itemId}`,
    { data: { due, show_without_time: showWithoutTime } }
  )
  expect(response.ok()).toBeTruthy()
}

test.describe('Planned', () => {
  test('shows what’s due across the lists, by when', async ({ page, playwright }) => {
    const { api, token, workspaceId, timeZone } = await freshUser(playwright, 'groups')
    const home = await createTaskList(api, workspaceId, 'Home')
    const shop = await createTaskList(api, workspaceId, 'Shop')
    await setDue(api, home, await addTaskItem(api, home, 'Pay rent'), `${civilDate(timeZone, -1)}T00:00:00`, true)
    await setDue(api, home, await addTaskItem(api, home, 'Water plants'), `${civilDate(timeZone, 0)}T00:00:00`, true)
    await setDue(api, shop, await addTaskItem(api, shop, 'Buy milk'), `${civilDate(timeZone, 1)}T09:30:00`, false)
    await setDue(api, shop, await addTaskItem(api, shop, 'Book flights'), `${civilDate(timeZone, 20)}T00:00:00`, true)
    await addTaskItem(api, home, 'Someday')

    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks')
    // A choice of one, not a pair of switches: the view shown is current
    const views = page.getByRole('group', { name: 'View' }).getByRole('button')
    await expect(views.filter({ hasText: 'Lists' })).toHaveAttribute('aria-current', 'true', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(views.first()).not.toHaveAttribute('aria-pressed')
    await page.getByRole('button', { name: 'Planned' }).click()
    await expect(page).toHaveURL(/[?&]view=planned/)
    await expect(views.filter({ hasText: 'Planned' })).toHaveAttribute('aria-current', 'true')
    await expect(views.filter({ hasText: 'Lists' })).not.toHaveAttribute('aria-current')

    const groups = page.getByTestId('planned-group')
    await expect(groups.getByRole('heading')).toHaveText(['Overdue', 'Today', 'Tomorrow', 'Later'])
    const milk = groups.getByTestId('task-item-row').filter({ hasText: 'Buy milk' })
    await expect(milk.getByTestId('task-item-list')).toHaveText('Shop')
    await expect(page.getByText('Someday')).toBeHidden()

    // Ticked off, it goes after the usual pause
    const plants = groups.getByTestId('task-item-row').filter({ hasText: 'Water plants' })
    await plants.getByRole('checkbox').check()
    await expect(plants).toBeHidden()

    // A task opens into its sheet from here too
    await groups.getByText('Book flights').click()
    await expect(page.getByTestId('task-sheet').getByLabel('Title')).toHaveValue('Book flights')

    // The view is in the address; Tasks opens on Lists
    await page.reload()
    await expect(groups.first()).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await page.goto('/tasks')
    await expect(page.getByTestId('task-list-card').first()).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(groups).toHaveCount(0)
  })

  test('says when nothing is planned, for everyone or for you', async ({ page, playwright }) => {
    const { api, token, userId, workspaceId, timeZone } = await freshUser(playwright, 'empty')
    const list = await createTaskList(api, workspaceId, 'Errands')

    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks?view=planned')
    await expect(page.getByRole('heading', { name: 'Nothing planned', exact: true })).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })

    const itemId = await addTaskItem(api, list, 'Post the parcel')
    await setDue(api, list, itemId, `${civilDate(timeZone, 2)}T00:00:00`, true)
    const row = page.getByTestId('task-item-row').filter({ hasText: 'Post the parcel' })
    await expect(row).toBeVisible()

    await page.getByTestId('assigned-to-me-toggle').click()
    await expect(page.getByRole('heading', { name: 'Nothing planned for you' })).toBeVisible()

    const assign = await api.put(`${API_BASE}/api/task-lists/${list}/items/${itemId}`, {
      data: { assignee_user_id: userId },
    })
    expect(assign.ok()).toBeTruthy()
    await expect(row).toBeVisible()
  })

  test('the keyboard walks Planned’s order, and the list name goes back to the lists', async ({ page, playwright }) => {
    const { api, token, workspaceId, timeZone } = await freshUser(playwright, 'keys')
    const list = await createTaskList(api, workspaceId, 'Chores')
    // Added later but due sooner: Planned puts it first
    const late = await addTaskItem(api, list, 'Clean gutters')
    await setDue(api, list, late, `${civilDate(timeZone, 9)}T00:00:00`, true)
    const soon = await addTaskItem(api, list, 'Take out bins')
    await setDue(api, list, soon, `${civilDate(timeZone, 1)}T00:00:00`, true)

    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks?view=planned')
    const rows = page.getByTestId('planned-group').getByTestId('task-item-row')
    await expect(rows).toHaveCount(2, { timeout: PAGE_LOAD_TIMEOUT })

    await page.keyboard.press('j')
    await expect(rows.filter({ hasText: 'Take out bins' }).getByTestId('task-item-open')).toBeFocused()
    await page.keyboard.press('Enter')
    const sheet = page.getByTestId('task-sheet')
    await expect(sheet.getByLabel('Title')).toHaveValue('Take out bins')

    await page.setViewportSize({ width: 1280, height: 800 })
    await sheet.getByRole('button', { name: 'Show in Chores' }).click()
    await expect(page).not.toHaveURL(/[?&]view=planned/)
    const row = page.getByTestId('task-list-card').getByTestId('task-item-row').filter({ hasText: 'Take out bins' })
    await expect(row.getByTestId('task-item-open')).toBeFocused()
  })

  test('deleting a task Planned doesn’t show leaves its tasks alone', async ({ page, playwright }) => {
    const { api, token, workspaceId, timeZone } = await freshUser(playwright, 'delete-unseen')
    const list = await createTaskList(api, workspaceId, 'Chores')
    const bins = await addTaskItem(api, list, 'Take out bins')
    await setDue(api, list, bins, `${civilDate(timeZone, 1)}T00:00:00`, true)
    const someday = await addTaskItem(api, list, 'Someday')

    await setupAuthenticatedPage(page, token)
    await page.goto(`/tasks?view=planned&task=${someday}`)
    const sheet = page.getByTestId('task-sheet')
    await sheet.getByRole('button', { name: 'Delete task' }).click({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(sheet).toBeHidden()

    const row = page.getByTestId('planned-group').getByTestId('task-item-row').filter({ hasText: 'Take out bins' })
    await expect(row).toBeVisible()
    await expect(row).not.toHaveAttribute('data-highlighted', 'true')
    await expect(row.getByTestId('task-item-open')).not.toBeFocused()
  })

  test('i adds to the highlighted task’s list, even one collapsed', async ({ page, playwright }) => {
    const { api, token, workspaceId, timeZone } = await freshUser(playwright, 'add-keys')
    await createTaskList(api, workspaceId, 'Home')
    const garden = await createTaskList(api, workspaceId, 'Garden')
    const mow = await addTaskItem(api, garden, 'Mow lawn')
    await setDue(api, garden, mow, `${civilDate(timeZone, 1)}T00:00:00`, true)

    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks')
    const card = page.getByTestId('task-list-card').filter({ hasText: 'Garden' })
    await card.getByTestId('collapse-list-button').click({ timeout: PAGE_LOAD_TIMEOUT })
    await page.getByRole('button', { name: 'Planned' }).click()
    await expect(page.getByTestId('planned-group')).toHaveCount(1)

    await page.keyboard.press('j')
    await page.keyboard.press('i')

    await expect(card.getByPlaceholder('Add a task…')).toBeFocused()
  })

  test('on a phone, Back still leaves Tasks after the list name took you to the task', async ({ page, playwright }) => {
    const { api, token, workspaceId } = await freshUser(playwright, 'back')
    const list = await createTaskList(api, workspaceId, 'Chores')
    await addTaskItem(api, list, 'Take out bins')

    await setupAuthenticatedPage(page, token)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/members')
    await page.goto('/tasks')
    await page.getByText('Take out bins').click({ timeout: PAGE_LOAD_TIMEOUT })
    const sheet = page.getByTestId('task-sheet')
    await sheet.getByRole('button', { name: 'Show in Chores' }).click()
    await expect(sheet).toBeHidden()

    await page.goBack()

    await expect(page).toHaveURL(/\/members/)
  })

  test('after ticking a task off with Space, j goes on to the next one', async ({ page, playwright }) => {
    const { api, token, workspaceId, timeZone } = await freshUser(playwright, 'tick-keys')
    const list = await createTaskList(api, workspaceId, 'Chores')
    const first = await addTaskItem(api, list, 'Take out bins')
    await setDue(api, list, first, `${civilDate(timeZone, 1)}T00:00:00`, true)
    const second = await addTaskItem(api, list, 'Clean gutters')
    await setDue(api, list, second, `${civilDate(timeZone, 5)}T00:00:00`, true)
    const third = await addTaskItem(api, list, 'Wash windows')
    await setDue(api, list, third, `${civilDate(timeZone, 9)}T00:00:00`, true)

    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks?view=planned')
    const rows = page.getByTestId('planned-group').getByTestId('task-item-row')
    await expect(rows).toHaveCount(3, { timeout: PAGE_LOAD_TIMEOUT })

    await page.keyboard.press('j')
    await page.keyboard.press('j')
    await expect(rows.filter({ hasText: 'Clean gutters' }).getByTestId('task-item-open')).toBeFocused()
    await page.keyboard.press(' ')
    await page.keyboard.press('j')

    await expect(rows.filter({ hasText: 'Wash windows' }).getByTestId('task-item-open')).toBeFocused()
  })

  test('once a task ticked off with Space has gone, j and k go on from its place', async ({ page, playwright }) => {
    const { api, token, workspaceId, timeZone } = await freshUser(playwright, 'gone-keys')
    const list = await createTaskList(api, workspaceId, 'Chores')
    const first = await addTaskItem(api, list, 'Take out bins')
    await setDue(api, list, first, `${civilDate(timeZone, 1)}T00:00:00`, true)
    const second = await addTaskItem(api, list, 'Clean gutters')
    await setDue(api, list, second, `${civilDate(timeZone, 5)}T00:00:00`, true)
    const third = await addTaskItem(api, list, 'Wash windows')
    await setDue(api, list, third, `${civilDate(timeZone, 9)}T00:00:00`, true)

    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks?view=planned')
    const rows = page.getByTestId('planned-group').getByTestId('task-item-row')
    await expect(rows).toHaveCount(3, { timeout: PAGE_LOAD_TIMEOUT })

    await page.keyboard.press('j')
    await page.keyboard.press('j')
    await page.keyboard.press(' ')
    await expect(rows).toHaveCount(2)
    await page.keyboard.press('j')

    await expect(rows.filter({ hasText: 'Wash windows' }).getByTestId('task-item-open')).toBeFocused()
    await page.keyboard.press('k')
    await expect(rows.filter({ hasText: 'Take out bins' }).getByTestId('task-item-open')).toBeFocused()
  })
})
