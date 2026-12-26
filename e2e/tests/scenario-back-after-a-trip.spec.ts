import type { APIRequestContext } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  addTaskItem,
  createTaskList,
  getObjectsByType,
} from '../helpers'
import { addListItem, listItem, untilStored } from '../scenarios'

const DAY = 24 * 60 * 60 * 1000

async function itemsOnServer(
  api: APIRequestContext,
  workspaceId: string
): Promise<string[]> {
  const response = await api.get(
    `${API_BASE}/api/task-lists?workspace_id=${workspaceId}`
  )
  const items = getObjectsByType(
    (await response.json()).objects,
    'taskItem'
  ) as unknown as { content: string }[]
  return items.map((item) => item.content).sort()
}

// Three weeks is inside the change log's 30 days; five is past them, so
// the cursor the phone kept must reset
for (const days of [21, 35]) {
  test(
    `[SYNC-S-007] back after ${days} days: the old data shows at once, then catches up, and the change queued before leaving is sent`,
    { tag: ['@SYNC-G-309', '@SYNC-G-803'] },
    async ({ twoClients }) => {
      test.slow()
      const { alice, bob, workspaceId } = twoClients
      const listId = await createTaskList(alice.api, workspaceId, 'Camping')
      const tentId = await addTaskItem(alice.api, listId, 'Tent')
      const stoveId = await addTaskItem(alice.api, listId, 'Stove')

      const phone = await bob.open('/tasks')
      await expect(listItem(phone, 'Camping', 'Stove')).toBeVisible({
        timeout: pageLoadTimeout(),
      })
      await untilStored(phone, 'Stove')
      await bob.goOffline()
      await addListItem(phone, 'Camping', 'Pegs')
      await bob.leave()

      // While Bob is away
      for (const name of ['Big tent', 'Family tent']) {
        const renamed = await alice.api.put(
          `${API_BASE}/api/task-lists/${listId}/items/${tentId}`,
          {
            data: { content: name },
          }
        )
        expect(renamed.ok()).toBe(true)
      }
      const deleted = await alice.api.delete(
        `${API_BASE}/api/task-lists/${listId}/items/${stoveId}`
      )
      expect(deleted.ok()).toBe(true)
      await addTaskItem(alice.api, listId, 'Lamp')
      const compacted = await alice.api.post(
        `${API_BASE}/api/test/compact-change-log`,
        {
          data: { days_later: days },
        }
      )
      expect(compacted.status()).toBe(204)

      // Back, with the phone's clock where the server's will be; the
      // catch-up is held back a moment to see what shows first
      await bob.context.clock.install({ time: Date.now() + days * DAY })
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      await bob.context.route('**/api/auth/ws-ticket', async (route) => {
        await held
        await route.continue()
      })
      await bob.goOnline()
      const back = await bob.open('/tasks')
      await expect(listItem(back, 'Camping', 'Stove')).toBeVisible({
        timeout: pageLoadTimeout(),
      })
      await expect(listItem(back, 'Camping', 'Pegs')).toBeVisible()
      await expect(back.getByText(`You've been offline for ${days} days`)).toBeVisible()
      release()

      await expect(listItem(back, 'Camping', 'Family tent')).toBeVisible({
        timeout: 30_000,
      })
      await expect(listItem(back, 'Camping', 'Lamp')).toBeVisible()
      await expect(listItem(back, 'Camping', 'Stove')).toHaveCount(0)
      await expect(listItem(back, 'Camping', 'Pegs')).toHaveCount(1)
      await expect
        .poll(() => itemsOnServer(alice.api, workspaceId), { timeout: 30_000 })
        .toEqual(['Family tent', 'Lamp', 'Pegs'])
      await expect(back.getByTestId('pending-changes-pill')).toBeHidden({
        timeout: 30_000,
      })
    }
  )
}
