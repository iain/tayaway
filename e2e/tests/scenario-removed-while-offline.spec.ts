import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, addTaskItem, createTaskList } from '../helpers'
import { addListItem, listCard, listItem, renameListItem, storedText } from '../scenarios'

test('[SYNC-S-005] removed while offline: the workspace leaves the device, and the queued changes are reported as not applied', { tag: ['@SYNC-G-701', '@SYNC-G-703'] }, async ({
  twoClients,
}) => {
  const { alice, bob, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Club kit')
  await addTaskItem(alice.api, listId, 'Shin pads')

  const phone = await bob.open('/tasks')
  await expect(listItem(phone, 'Club kit', 'Shin pads')).toBeVisible({ timeout: pageLoadTimeout() })
  await bob.goOffline()
  await renameListItem(phone, 'Club kit', 'Shin pads', 'Shin guards')
  await addListItem(phone, 'Club kit', 'Water bottle')

  const removed = await alice.api.post(`${API_BASE}/api/test/remove-member`, {
    data: { email: bob.email, workspace_id: workspaceId },
  })
  expect(removed.status()).toBe(204)

  await bob.goOnline()
  await expect(listCard(phone, 'Club kit')).toHaveCount(0, { timeout: 30_000 })
  await expect(phone.getByTestId('pending-changes-pill')).toHaveText(/2 changes couldn't be saved/, {
    timeout: 30_000,
  })
  await expect.poll(async () => (await storedText(phone)).includes('Club kit'), { timeout: 30_000 }).toBe(false)
})
