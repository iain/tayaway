import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT } from '../helpers'
import { addListItem, createList, deleteList, listCard, listsOnServer, renameList } from '../scenarios'

test('[SYNC-S-003] create, edit, delete while offline: everyone ends up as if nothing happened, with no errors', async ({
  twoClients,
}) => {
  test.slow()
  const { alice, bob, workspaceId } = twoClients
  const phone = await alice.open('/tasks')
  await expect(phone.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })
  const home = await bob.open('/tasks')
  await expect(home.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })

  await alice.goOffline()
  await createList(phone, 'Picnic')
  await renameList(phone, 'Picnic', 'Beach picnic')
  await addListItem(phone, 'Beach picnic', 'Sandwiches')
  await deleteList(phone, 'Beach picnic')
  await alice.goOnline()

  await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
  await expect(phone.getByText(/couldn't be saved/)).toHaveCount(0)
  expect(await listsOnServer(bob.api, workspaceId)).toEqual([])
  await expect(listCard(phone, 'picnic')).toHaveCount(0)
  await expect(listCard(home, 'picnic')).toHaveCount(0)
  await home.reload()
  await expect(home.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })
  await expect(listCard(home, 'picnic')).toHaveCount(0)
})
