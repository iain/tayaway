import type { APIRequestContext } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, addTaskItem, createTaskList, getObjectsByType } from '../helpers'
import { addListItem, listItem } from '../scenarios'

async function itemsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
  return items.map((item) => item.content).sort()
}

test(
  '[SYNC-S-013] reload mid-sync: nothing is lost or sent twice, and the reloaded app shows the same state',
  { tag: ['@SYNC-G-101', '@SYNC-G-102'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: pageLoadTimeout() })
    await bob.goOffline()
    for (const item of ['Pegs', 'Rope', 'Stove']) {
      await addListItem(phone, 'Camping', item)
    }
    // Something for the catch-up to bring
    await addTaskItem(alice.api, listId, 'Lamp')

    // Each send reaches the server but its answer takes a while, so the
    // reload lands among them and loses an answer
    let sent = 0
    let isSlow = true
    await phone.route('**/api/task-lists/*/items', async (route) => {
      if (isSlow) {
        const response = await route.fetch()
        sent++
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        await route.fulfill({ response }).catch(() => {})
      } else {
        await route.fallback()
      }
    })
    await bob.goOnline()
    await expect.poll(() => sent, { timeout: 30_000 }).toBeGreaterThan(0)
    await phone.reload()
    // Not unrouteAll: Playwright sends the requests under way again when their
    // handler is taken off
    isSlow = false

    const everything = ['Lamp', 'Pegs', 'Rope', 'Stove', 'Tent']
    await expect.poll(() => itemsOnServer(alice.api, workspaceId), { timeout: 30_000 }).toEqual(everything)
    for (const item of everything) {
      await expect(listItem(phone, 'Camping', item)).toHaveCount(1, { timeout: 30_000 })
    }
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    // Still exactly once, after the app has had time to resend anything
    expect(await itemsOnServer(alice.api, workspaceId)).toEqual(everything)
  }
)
