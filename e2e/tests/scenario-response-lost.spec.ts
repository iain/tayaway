import type { Route } from '@playwright/test'
import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, createTaskList, getObjectsByType } from '../helpers'
import { addListItem, listItem } from '../scenarios'

test('[SYNC-S-006] response lost mid-request: the client sends the change again later, and it is applied once', async ({
  twoClients,
}) => {
  const { alice, bob, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Train snacks')
  async function itemsOnServer(): Promise<string[]> {
    const response = await bob.api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
    const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
    return items.map((item) => item.content)
  }
  const phone = await alice.open('/tasks')
  await expect(phone.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })

  // The first add reaches the server; its answer is lost in the tunnel
  let sent = 0
  await phone.route(`**/api/task-lists/${listId}/items`, async (route: Route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback()
    } else {
      sent += 1
      if (sent === 1) {
        await route.fetch()
        await route.abort('internetdisconnected')
      } else {
        await route.fallback()
      }
    }
  })
  await addListItem(phone, 'Train snacks', 'Crisps')

  await expect.poll(() => sent, { timeout: 30_000 }).toBeGreaterThan(1)
  await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
  await expect.poll(() => itemsOnServer(), { timeout: 30_000 }).toEqual(['Crisps'])
  await expect(listItem(phone, 'Train snacks', 'Crisps')).toHaveCount(1)

  const home = await bob.open('/tasks')
  await expect(listItem(home, 'Train snacks', 'Crisps')).toHaveCount(1, { timeout: PAGE_LOAD_TIMEOUT })
})
