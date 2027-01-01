import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, createTaskList, getObjectsByType } from '../helpers'
import type { APIRequestContext } from '@playwright/test'
import { addListItem, closeUndo, listItem, renameListItem } from '../scenarios'

async function itemsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
  return items.map((item) => item.content)
}

test(
  '[SYNC-S-020] lost response, then a rename and a delete offline: the item is gone everywhere and never comes back',
  { tag: ['@SYNC-G-102', '@SYNC-G-107', '@SYNC-G-303', '@SYNC-G-1013'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    await createTaskList(alice.api, workspaceId, 'Groceries')
    const phone = await alice.open('/tasks')
    await expect(phone.getByTestId('task-list-card').filter({ hasText: 'Groceries' })).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    const home = await bob.open('/tasks')
    await expect(home.getByTestId('task-list-card').filter({ hasText: 'Groceries' })).toBeVisible({
      timeout: pageLoadTimeout(),
    })

    // The create reaches the server, but its answer never reaches the phone
    let reached = false
    await phone.route('**/api/task-lists/*/items', async (route) => {
      if (route.request().method() === 'POST' && !reached) {
        reached = true
        await route.fetch()
        await route.abort('failed')
      } else {
        await route.fallback()
      }
    })
    await addListItem(phone, 'Groceries', 'Bread')
    await expect.poll(() => reached, { timeout: 15_000 }).toBe(true)
    await alice.goOffline()

    await renameListItem(phone, 'Groceries', 'Bread', 'Rye bread')
    await listItem(phone, 'Groceries', 'Rye bread').getByTestId('task-item-open').click()
    await phone.getByTestId('task-sheet').getByRole('button', { name: 'Delete task' }).click()
    await expect(listItem(phone, 'Groceries', 'Rye bread')).toBeHidden()
    await closeUndo(phone)
    await alice.goOnline()

    await expect.poll(() => itemsOnServer(alice.api, workspaceId), { timeout: 30_000 }).toEqual([])
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(phone.getByText(/couldn't be saved/)).toHaveCount(0)
    for (const page of [phone, home]) {
      await expect(page.getByText('Bread')).toHaveCount(0)
      await page.reload()
      await expect(page.getByTestId('task-list-card').filter({ hasText: 'Groceries' })).toBeVisible({
        timeout: pageLoadTimeout(),
      })
      await expect(page.getByText('Bread')).toHaveCount(0)
    }
  }
)
