import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, addTaskItem, createTaskList, getObjectsByType } from '../helpers'
import type { APIRequestContext, Page } from '@playwright/test'
import { addListItem, listItem } from '../scenarios'

async function itemsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
  return items.map((item) => item.content).sort()
}

// What a cache written by an older build looks like to the new one
async function replaceWithOlderCache(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      indexedDB.deleteDatabase('tayaway-pool-cache')
      const open = indexedDB.open('tayaway-pool-cache', 4)
      open.onupgradeneeded = () => {
        for (const name of ['objects', 'meta', 'pendingUpdates']) {
          open.result.createObjectStore(name, { keyPath: 'key' })
        }
        open.transaction!.objectStore('meta').put({ key: 'cacheVersion', cacheVersion: 34 })
      }
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    db.close()
  })
}

test(
  '[SYNC-S-008] a new version that needs an update while changes are queued: the update keeps them and sends them',
  { tag: ['@SYNC-G-101', '@SYNC-G-802', '@SYNC-G-807'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')
    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: pageLoadTimeout() })

    await bob.goOffline()
    await addListItem(phone, 'Camping', 'Pegs')

    // Meanwhile a version is deployed that no longer supports this one
    const tooOld = '**/api/**'
    await phone.route(tooOld, (route) => route.fulfill({ status: 426, json: { error: 'Update required' } }))
    await bob.goOnline()
    await expect(phone.getByRole('alertdialog', { name: 'Update required' })).toBeVisible({ timeout: 30_000 })
    expect(await itemsOnServer(alice.api, workspaceId)).toEqual(['Tent'])

    // The update arrives, with a new cache format
    await replaceWithOlderCache(phone)
    await phone.unroute(tooOld)
    await phone.getByRole('button', { name: 'Taking too long? Reload now' }).click()

    await expect.poll(() => itemsOnServer(alice.api, workspaceId), { timeout: 30_000 }).toEqual(['Pegs', 'Tent'])
    await expect(listItem(phone, 'Camping', 'Pegs')).toBeVisible({ timeout: 30_000 })
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(phone.getByText(/couldn't be saved/)).toHaveCount(0)
  }
)
