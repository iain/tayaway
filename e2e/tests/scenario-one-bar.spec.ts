import type { APIRequestContext } from '@playwright/test'
import { impair, test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, addTaskItem, createTaskList, getObjectsByType } from '../helpers'
import { addListItem, listItem, storedText } from '../scenarios'

// Most requests are lost, the rest slow, and the socket keeps stalling. There
// and back always takes over 3 s, from where the app calls a connection poor.
const ONE_BAR = { latencyMs: 1_550, jitterMs: 700, lossRate: 0.6, stallRate: 0.2, stallMs: 4_000 }

async function itemsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
  return items.map((item) => item.content).sort()
}

test(
  '[SYNC-S-015] one bar of signal: the app says so, keeps working from what it has, and gets each change through once',
  { tag: ['@SYNC-G-104', '@SYNC-G-1002', '@SYNC-G-1007', '@SYNC-G-1010'] },
  async ({ twoClients }, testInfo) => {
    test.setTimeout(240_000)
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: pageLoadTimeout() })
    await expect.poll(() => storedText(phone)).toContain('Tent')
    await impair(bob.context, ONE_BAR, testInfo.retry + 7)

    // Opened again on the bad connection, it shows what it has, not a spinner
    await phone.reload()
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: pageLoadTimeout() })
    await expect(phone.getByText('Loading...')).toBeHidden()

    for (const item of ['Pegs', 'Rope']) {
      await addListItem(phone, 'Camping', item)
    }
    await phone.getByTestId('user-menu-button').click()
    await phone.getByRole('menuitem', { name: 'Sync status' }).click()
    const panel = phone.getByTestId('sync-status-panel')
    await expect(panel).toContainText('Connection is poor', { timeout: 60_000 })
    await phone.keyboard.press('Escape')

    await expect
      .poll(() => itemsOnServer(alice.api, workspaceId), { timeout: 120_000, intervals: [2_000] })
      .toEqual(['Pegs', 'Rope', 'Tent'])
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 120_000 })
    for (const item of ['Pegs', 'Rope', 'Tent']) {
      await expect(listItem(phone, 'Camping', item)).toHaveCount(1)
    }
    expect(await itemsOnServer(alice.api, workspaceId)).toEqual(['Pegs', 'Rope', 'Tent'])
  }
)
