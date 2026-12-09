import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList } from '../helpers'
import { listCard, listItem, openSyncPanel, renameListItem } from '../scenarios'

test('[SYNC-S-004] parent deleted while I edit a child: the list is gone for both, and the editor is told why their edit failed', async ({
  twoClients,
}) => {
  const { alice, bob, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Camping')
  await addTaskItem(alice.api, listId, 'Tent')

  const phone = await alice.open('/tasks')
  await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await alice.goOffline()
  await renameListItem(phone, 'Camping', 'Tent', 'Big tent')

  const deleted = await bob.api.delete(`${API_BASE}/api/task-lists/${listId}`)
  expect(deleted.ok()).toBe(true)

  await alice.goOnline()
  await expect(listCard(phone, 'Camping')).toHaveCount(0, { timeout: 30_000 })
  await expect(phone.getByTestId('pending-changes-pill')).toHaveText(/1 change couldn't be saved/, {
    timeout: 30_000,
  })
  const panel = await openSyncPanel(phone)
  await expect(panel).toContainText("couldn't be saved")
  await expect(panel).toContainText(/not found/i)

  const home = await bob.open('/tasks')
  await expect(home.getByTestId('page-title')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await expect(listCard(home, 'Camping')).toHaveCount(0)
})
