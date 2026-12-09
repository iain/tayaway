import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList } from '../helpers'
import { listItem } from '../scenarios'

test(
  '[SYNC-S-025] a live update overtakes the catch-up: the client ends on the live change, not the older catch-up data',
  { tag: ['@SYNC-G-308', '@SYNC-G-302'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    const tentId = await addTaskItem(alice.api, listId, 'Tent')
    const rename = async (content: string) => {
      const response = await alice.api.put(`${API_BASE}/api/task-lists/${listId}/items/${tentId}`, {
        data: { content },
      })
      expect(response.ok()).toBe(true)
    }

    // Once armed, the server's message carrying "Big tent" waits until the
    // one carrying "Family tent" has been delivered
    let armed = false
    let held: string | null = null
    let overtaken = false
    await bob.page.routeWebSocket(/\/ws/, (client) => {
      const server = client.connectToServer()
      client.onMessage((message) => server.send(message))
      server.onMessage((message) => {
        const text = message.toString()
        if (armed && held === null && text.includes('Big tent')) {
          held = text
        } else if (held !== null && text.includes('Family tent')) {
          client.send(text)
          client.send(held)
          held = null
          armed = false
          overtaken = true
        } else {
          client.send(text)
        }
      })
    })

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await bob.goOffline()
    await rename('Big tent')

    armed = true
    await bob.goOnline()
    // The catch-up is on its way and held; the live change follows it
    await expect.poll(() => held !== null, { timeout: 30_000 }).toBe(true)
    await rename('Family tent')
    await expect.poll(() => overtaken, { timeout: 30_000 }).toBe(true)

    await expect(listItem(phone, 'Camping', 'Family tent')).toBeVisible({ timeout: 30_000 })
    await expect(listItem(phone, 'Camping', 'Big tent')).toHaveCount(0)
  }
)
