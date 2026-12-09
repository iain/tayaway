import { test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  pageLoadTimeout(),
  addTaskItem,
  createTaskList,
  getObjectsByType,
} from '../helpers'
import type { APIRequestContext } from '@playwright/test'
import { addListItem, listItem, renameListItem } from '../scenarios'

const HOUR = 60 * 60 * 1000

async function itemsOnServer(
  api: APIRequestContext,
  workspaceId: string
): Promise<{ id: string; content: string }[]> {
  const response = await api.get(
    `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
  )
  return getObjectsByType(
    (await response.json()).objects,
    'taskItem'
  ) as unknown as {
    id: string
    content: string
  }[]
}

for (const [wrong, offset] of [
  ['behind', -HOUR],
  ['ahead', HOUR],
] as const) {
  test(
    `[SYNC-S-011] phone clock an hour ${wrong}: changes sync in the order they were made and pending markers clear`,
    { tag: ['@SYNC-G-318', '@SYNC-G-403'] },
    async ({ twoClients }) => {
      test.slow()
      const { alice, bob, workspaceId } = twoClients
      const listId = await createTaskList(alice.api, workspaceId, 'Camping')
      const itemId = await addTaskItem(alice.api, listId, 'Tent')
      const rename = async (id: string, content: string) => {
        const response = await alice.api.put(
          `${API_BASE}/api/task-lists/${listId}/items/${id}`,
          { data: { content } }
        )
        expect(response.ok()).toBe(true)
      }

      await bob.context.clock.install({ time: Date.now() + offset })
      const phone = await bob.open('/tasks')
      const skew = (await phone.evaluate(() => Date.now())) - Date.now()
      expect(Math.abs(skew - offset)).toBeLessThan(HOUR / 2)
      await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({
        timeout: pageLoadTimeout(),
      })

      // A change made after Bob's clock says it is still shows
      await rename(itemId, 'Big tent')
      await expect(listItem(phone, 'Camping', 'Big tent')).toBeVisible({
        timeout: 30_000,
      })

      // Bob's own later change wins, and is confirmed
      await renameListItem(phone, 'Camping', 'Big tent', 'Small tent')
      await addListItem(phone, 'Camping', 'Pegs')
      await expect
        .poll(
          async () =>
            (await itemsOnServer(alice.api, workspaceId))
              .map((item) => item.content)
              .sort(),
          { timeout: 30_000 }
        )
        .toEqual(['Pegs', 'Small tent'])
      await expect(phone.getByTestId('pending-changes-pill')).toHaveCount(0, {
        timeout: 30_000,
      })

      // And Alice's changes after that show over Bob's edit and his create
      const pegs = (await itemsOnServer(alice.api, workspaceId)).find(
        (item) => item.content === 'Pegs'
      )
      await rename(itemId, 'Tarp')
      await rename(pegs!.id, 'Tent pegs')
      await expect(listItem(phone, 'Camping', 'Tarp')).toBeVisible({
        timeout: 30_000,
      })
      await expect(listItem(phone, 'Camping', 'Tent pegs')).toBeVisible({
        timeout: 30_000,
      })
      await expect(listItem(phone, 'Camping', 'Small tent')).toHaveCount(0)
    }
  )
}
