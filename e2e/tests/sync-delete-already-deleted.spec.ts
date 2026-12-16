import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, createTaskList } from '../helpers'
import { deleteList, listCard } from '../scenarios'

// The server answers a delete of something it deleted recently with 410:
// that is what the delete wanted, so it must not come back
test('[SYNC-G-303] a list deleted offline that another member deleted meanwhile stays deleted, and nothing failed', async ({
  twoClients,
}) => {
  const { alice, bob, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Camping')

  const phone = await alice.open('/tasks')
  await expect(listCard(phone, 'Camping')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await alice.goOffline()
  await deleteList(phone, 'Camping')

  const deleted = await bob.api.delete(`${API_BASE}/api/task-lists/${listId}`)
  expect(deleted.ok()).toBe(true)

  await alice.goOnline()
  await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
  await expect(listCard(phone, 'Camping')).toHaveCount(0)
  await phone.reload()
  await expect(phone.getByTestId('page-title')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await expect(listCard(phone, 'Camping')).toHaveCount(0)
})
