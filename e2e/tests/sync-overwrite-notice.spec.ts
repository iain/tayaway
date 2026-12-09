import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, createBareEvent } from '../helpers'
import { renameEvent, setRole } from '../scenarios'

test(
  'someone told their rename was replaced by one made without seeing it can read their value and put it back',
  { tag: ['@SYNC-G-504'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    await setRole(alice.api, workspaceId, bob.userId, 'admin')
    const eventId = await createBareEvent(alice.api, 'Picnic')

    const alicePage = await alice.open(`/events/${eventId}`)
    const bobPage = await bob.open(`/events/${eventId}`)
    await expect(alicePage.getByTestId('event-name')).toHaveText('Picnic', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(bobPage.getByTestId('event-name')).toHaveText('Picnic', {
      timeout: PAGE_LOAD_TIMEOUT,
    })
    await expect(bobPage.getByLabel('1 unread')).toBeVisible({
      timeout: 30_000,
    })

    await bob.goOffline()
    await renameEvent(alicePage, 'Beach picnic')
    await renameEvent(bobPage, 'Park picnic')
    await bob.goOnline()
    await expect(bobPage.getByTestId('pending-changes-pill')).toHaveCount(0, {
      timeout: 30_000,
    })
    await expect(alicePage.getByTestId('event-name')).toHaveText(
      'Park picnic',
      { timeout: 30_000 }
    )

    await expect(alicePage.getByLabel('1 unread')).toBeVisible({
      timeout: 30_000,
    })
    await alicePage.getByRole('button', { name: 'Notifications' }).click()
    await expect(alicePage.getByText(/changed .* after you/)).toBeVisible()
    await expect(
      alicePage.getByText('Your name was “Beach picnic”.')
    ).toBeVisible()
    await alicePage.keyboard.press('Escape')

    await renameEvent(alicePage, 'Beach picnic')
    await expect(bobPage.getByTestId('event-name')).toHaveText('Beach picnic', {
      timeout: 30_000,
    })
  }
)
