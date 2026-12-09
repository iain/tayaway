import type { APIRequestContext } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  pageLoadTimeout(),
  addMemberToWorkspace,
  addTaskItem,
  createTaskList,
  getObjectsByType,
  getTestSession,
  newApiContext,
} from '../helpers'
import { listCard, listItem } from '../scenarios'

const OTHERS = 18

async function itemsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as { content: string }[]
  return items.map((item) => item.content).sort()
}

test(
  '[SYNC-S-012] twenty members change one list at once: every open client ends on what the server has',
  { tag: ['@SYNC-G-301', '@SYNC-G-302', '@SYNC-G-304', '@SYNC-G-311', '@SYNC-G-503'] },
  async ({ twoClients, playwright }, testInfo) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Party')
    const sharedId = await addTaskItem(alice.api, listId, 'Snacks')

    const others: APIRequestContext[] = []
    for (let n = 0; n < OTHERS; n++) {
      const api = await newApiContext(playwright)
      const email = `member${n}-${testInfo.workerIndex}-${Date.now()}@example.com`
      await getTestSession(api, email, `Member ${n}`)
      await addMemberToWorkspace(alice.api, workspaceId, email)
      others.push(api)
    }

    const laptop = await alice.open('/tasks')
    const phone = await bob.open('/tasks')
    for (const page of [laptop, phone]) {
      await expect(listItem(page, 'Party', 'Snacks')).toBeVisible({ timeout: pageLoadTimeout() })
    }

    // Everyone at once: an item each, and the shared one renamed by all
    await Promise.all(
      others.map(async (api, n) => {
        const added = await api.post(`${API_BASE}/api/task-lists/${listId}/items`, {
          data: { content: `Item ${n}` },
        })
        expect(added.ok()).toBe(true)
        const renamed = await api.put(`${API_BASE}/api/task-lists/${listId}/items/${sharedId}`, {
          data: { content: `Snacks by ${n}` },
        })
        expect(renamed.ok()).toBe(true)
      })
    )

    // And a last change to an item nothing else touched
    const last = await others[0]!.post(`${API_BASE}/api/task-lists/${listId}/items`, {
      data: { content: 'Ice' },
    })
    expect(last.ok()).toBe(true)

    const onServer = await itemsOnServer(alice.api, workspaceId)
    expect(onServer).toHaveLength(OTHERS + 2)
    for (const page of [laptop, phone]) {
      await expect
        .poll(
          async () =>
            (await listCard(page, 'Party').getByTestId('task-item-content').allTextContents())
              .map((text) => text.trim())
              .sort(),
          { timeout: 30_000 }
        )
        .toEqual(onServer)
    }

    for (const api of others) {
      await api.dispose()
    }
  }
)
