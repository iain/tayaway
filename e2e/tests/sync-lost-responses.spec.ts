import { test, expect, Page, APIRequestContext } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  addTaskItem,
  createTaskList,
  getObjectsByType,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'

// Sync Engine v2: a mutation whose response is lost (the connection drops
// after the server applied it) must still take effect exactly once, even
// when the user keeps editing the same object before the queue is flushed.
// See doc/sync/bugs-to-verify.md.

type TaskItem = {
  id: string
  taskListId: string
  content: string
  completedAt: string | null
}

// The first task mutation reaches the server, but its response never reaches
// the app. Later ones fail before reaching the server until `release()`, so
// the test decides when the queue can flush.
async function loseFirstResponse(page: Page): Promise<{ release: () => void }> {
  let lost = false
  let held = true
  await page.route('**/api/task-lists/**', async (route) => {
    if (route.request().method() === 'GET') {
      return route.fallback()
    } else if (!lost) {
      lost = true
      await route.fetch()
      return route.abort('failed')
    } else if (held) {
      return route.abort('failed')
    } else {
      return route.fallback()
    }
  })
  return {
    release: () => {
      held = false
    },
  }
}

async function itemsOnServer(
  api: APIRequestContext,
  listId: string
): Promise<TaskItem[]> {
  const workspaceId = await getWorkspaceId(api)
  const response = await api.get(
    `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
  )
  const items = getObjectsByType<TaskItem & { objectType: string }>(
    (await response.json()).objects,
    'taskItem'
  )
  return items.filter((item) => item.taskListId === listId)
}

test.describe('[SYNC-G-102] lost responses', () => {
  // Retries back off from 5s, so a held flush can take a while to resume.
  test.setTimeout(90_000)

  let api: APIRequestContext

  test.afterEach(async () => {
    await api.dispose()
  })

  async function openList(page: Page, email: string, listName: string) {
    const { token } = await getTestSession(api, email, 'Lost Response User')
    const listId = await createTaskList(
      api,
      await getWorkspaceId(api),
      listName
    )
    return {
      token,
      listId,
      card: page.getByTestId('task-list-card').filter({ hasText: listName }),
    }
  }

  async function waitForQueueToDrain(page: Page) {
    await expect(page.getByTestId('pending-changes-pill')).toBeHidden({
      timeout: 60_000,
    })
  }

  test(
    'a resent change does not undo a later change by someone else',
    { tag: '@SYNC-G-107' },
    async ({ page, playwright }) => {
      test.fail(true, 'Known gap: bug 1 in doc/sync/bugs-to-verify.md')
      api = await newApiContext(playwright)
      const { token, listId, card } = await openList(
        page,
        'lost-response-merge@example.com',
        'Lost Merge'
      )
      const itemId = await addTaskItem(api, listId, 'Milk')
      await setupAuthenticatedPage(page, token)
      await page.goto('/tasks')
      await expect(card.getByText('Milk')).toBeVisible({
        timeout: PAGE_LOAD_TIMEOUT,
      })

      const network = await loseFirstResponse(page)
      await card.getByRole('checkbox', { name: 'Mark Milk complete' }).check()
      await expect(page.getByTestId('pending-changes-pill')).toBeVisible({
        timeout: 10_000,
      })

      // Someone else unchecks it after the server applied the check.
      await api.put(`${API_BASE}/api/task-lists/${listId}/items/${itemId}`, {
        data: { completed: false },
      })

      await card.getByTestId('task-item-content').click()
      await card.getByTestId('task-item-edit-input').fill('Oat milk')
      await card.getByTestId('task-item-edit-input').press('Enter')
      network.release()
      await waitForQueueToDrain(page)

      const [item] = await itemsOnServer(api, listId)
      expect(item.content).toBe('Oat milk')
      expect(item.completedAt).toBeNull()
    }
  )

  test(
    'deleting an item whose create response was lost deletes it on the server',
    { tag: ['@SYNC-G-107', '@SYNC-G-303', '@SYNC-S-020'] },
    async ({ page, playwright }) => {
      test.fail(true, 'Known gap: bug 2 in doc/sync/bugs-to-verify.md')
      api = await newApiContext(playwright)
      const { token, listId, card } = await openList(
        page,
        'lost-response-delete@example.com',
        'Lost Delete'
      )
      await setupAuthenticatedPage(page, token)
      await page.goto('/tasks')
      await expect(card).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

      const network = await loseFirstResponse(page)
      await card.getByPlaceholder('Add an item...').fill('Bread')
      await card.getByPlaceholder('Add an item...').press('Enter')
      await expect(page.getByTestId('pending-changes-pill')).toBeVisible({
        timeout: 10_000,
      })

      await card
        .getByTestId('task-item-row')
        .filter({ hasText: 'Bread' })
        .getByTestId('item-menu-button')
        .click()
      await page.getByTestId('delete-item-button').click()
      await expect(card.getByText('Bread')).toBeHidden()
      // The delete joins the queue when its undo window closes. The pill then
      // counts both changes, or disappears if the queue cancelled them out.
      const pill = page.getByTestId('pending-changes-pill')
      await expect
        .poll(
          async () =>
            (await pill.isVisible()) ? pill.innerText() : 'nothing pending',
          { timeout: 15_000 }
        )
        .toMatch(/2 change|2 pending|nothing pending/)
      network.release()
      await waitForQueueToDrain(page)

      expect(await itemsOnServer(api, listId)).toEqual([])
    }
  )

  test(
    'editing an item whose create response was lost saves the edit on the server',
    { tag: ['@SYNC-G-107', '@SYNC-S-020'] },
    async ({ page, playwright }) => {
      test.fail(true, 'Known gap: bug 3 in doc/sync/bugs-to-verify.md')
      api = await newApiContext(playwright)
      const { token, listId, card } = await openList(
        page,
        'lost-response-edit@example.com',
        'Lost Edit'
      )
      await setupAuthenticatedPage(page, token)
      await page.goto('/tasks')
      await expect(card).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

      const network = await loseFirstResponse(page)
      await card.getByPlaceholder('Add an item...').fill('Eggs')
      await card.getByPlaceholder('Add an item...').press('Enter')
      await expect(page.getByTestId('pending-changes-pill')).toBeVisible({
        timeout: 10_000,
      })

      await card.getByTestId('task-item-content').click()
      await card.getByTestId('task-item-edit-input').fill('Twelve eggs')
      await card.getByTestId('task-item-edit-input').press('Enter')
      network.release()
      await waitForQueueToDrain(page)

      const [item] = await itemsOnServer(api, listId)
      expect(item.content).toBe('Twelve eggs')
    }
  )
})
