import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList, getObjectsByType } from '../helpers'
import { addListItem, listItem } from '../scenarios'

async function itemsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
  return items.map((item) => item.content).sort()
}

test(
  '[SYNC-S-024] server restored from a backup: the client resets, drops what the server no longer has, and sends its unsent change',
  { tag: ['@SYNC-G-309', '@SYNC-G-801', '@SYNC-G-808'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    // Made after the backup the server will be restored from
    const lampId = await addTaskItem(alice.api, listId, 'Lamp')
    await expect(listItem(phone, 'Camping', 'Lamp')).toBeVisible({ timeout: 30_000 })

    await bob.goOffline()
    await addListItem(phone, 'Camping', 'Pegs')
    const restored = await alice.api.post(`${API_BASE}/api/test/restore-backup`, {
      data: { task_item_ids: [lampId] },
    })
    expect(restored.status()).toBe(204)
    expect(await itemsOnServer(alice.api, workspaceId)).toEqual(['Tent'])

    await bob.goOnline()
    await expect(listItem(phone, 'Camping', 'Lamp')).toHaveCount(0, { timeout: 30_000 })
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible()
    await expect(listItem(phone, 'Camping', 'Pegs')).toBeVisible()
    await expect.poll(() => itemsOnServer(alice.api, workspaceId), { timeout: 30_000 }).toEqual(['Pegs', 'Tent'])
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
  }
)
