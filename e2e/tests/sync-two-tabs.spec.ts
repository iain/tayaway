import { test, expect, type APIRequestContext } from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  setupAuthenticatedPage,
  getWorkspaceId,
  createTaskList,
  getObjectsByType,
  newApiContext,
} from '../helpers'

async function itemsOnServer(api: APIRequestContext, listId: string) {
  const workspaceId = await getWorkspaceId(api)
  const response = await api.get(
    `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
  )
  return getObjectsByType<{
    objectType: string
    taskListId: string
    content: string
  }>((await response.json()).objects, 'taskItem')
    .filter((item) => item.taskListId === listId)
    .map((item) => item.content)
    .sort()
}

// Two tabs share one queue and one mutation counter (OQ-7). If both sent,
// a higher number could overtake a lower one and the server would drop the
// lower one as a duplicate (SYNC-G-901).
test('[SYNC-G-901] changes made in two tabs at once all reach the server', async ({
  context,
  playwright,
}) => {
  const api = await newApiContext(playwright)
  const { token } = await getTestSession(
    api,
    `e2e-two-tabs-${Date.now().toString(36)}@example.com`,
    'Two Tabs User'
  )
  const listId = await createTaskList(
    api,
    await getWorkspaceId(api),
    'Two tabs'
  )

  const first = await context.newPage()
  const second = await context.newPage()
  for (const page of [first, second]) {
    await setupAuthenticatedPage(page, token)
    await page.goto('/tasks')
    await expect(page.getByText('Two tabs')).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
  }

  const expected: string[] = []
  for (let i = 0; i < 4; i++) {
    for (const [name, page] of [
      ['first', first],
      ['second', second],
    ] as const) {
      const content = `${name} ${i}`
      expected.push(content)
      const input = page
        .getByTestId('task-list-card')
        .filter({ hasText: 'Two tabs' })
        .getByPlaceholder('Add an item...')
      await input.fill(content)
      await input.press('Enter')
    }
  }

  await expect
    .poll(() => itemsOnServer(api, listId), { timeout: 30_000 })
    .toEqual(expected.sort())
  await api.dispose()
})
