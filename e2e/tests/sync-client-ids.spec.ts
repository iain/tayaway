import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT } from '../helpers'
import { addListItem, createList, listItem, listsOnServer } from '../scenarios'

test(
  'items added offline to a list made offline reach the server under it',
  { tag: ['@SYNC-G-203'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const phone = await alice.open('/tasks')
    await expect(phone.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })
    const home = await bob.open('/tasks')
    await expect(home.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })

    await alice.goOffline()
    await createList(phone, 'Picnic')
    await addListItem(phone, 'Picnic', 'Sandwiches')
    await addListItem(phone, 'Picnic', 'Lemonade')
    await alice.goOnline()

    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(phone.getByText(/couldn't be saved/)).toHaveCount(0)
    expect(await listsOnServer(bob.api, workspaceId)).toEqual(['Picnic'])
    await home.reload()
    await expect(home.getByTestId('page-title')).toContainText('Tasks', { timeout: PAGE_LOAD_TIMEOUT })
    await expect(listItem(home, 'Picnic', 'Sandwiches')).toBeVisible()
    await expect(listItem(home, 'Picnic', 'Lemonade')).toBeVisible()
  }
)
