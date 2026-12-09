import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList } from '../helpers'
import { listItem } from '../scenarios'

test(
  '[SYNC-S-023] storage evicted: the app rebuilds from the server and says unsent changes may be lost',
  { tag: ['@SYNC-G-105'] },
  async ({ twoClients }) => {
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect.poll(() => phone.evaluate(() => localStorage.getItem('tayaway_storage_marker'))).not.toBeNull()

    // The browser deletes the databases while the app isn't running,
    // leaving localStorage
    const origin = new URL(phone.url()).origin
    await phone.goto('about:blank')
    const browser = await bob.context.newCDPSession(phone)
    await browser.send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb' })
    await browser.detach()

    await phone.goto('/tasks')
    await expect(phone.getByText("This device deleted the app's stored data")).toBeVisible({
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: 30_000 })
  }
)
