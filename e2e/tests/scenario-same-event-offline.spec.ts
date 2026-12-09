import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, createBareEvent, futureCalendarDate } from '../helpers'
import { renameEvent, setEventDates, setRole } from '../scenarios'

test(
  '[SYNC-S-002] two people edit the same event offline: both end up with the same event, and the one whose title lost is told what it was',
  { tag: ['@SYNC-G-504', '@SYNC-G-501'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    await setRole(alice.api, workspaceId, bob.userId, 'admin')
    const eventId = await createBareEvent(alice.api, 'Weekend away')
    const start = futureCalendarDate(3, 10)
    const end = futureCalendarDate(3, 14)

    const alicePage = await alice.open(`/events/${eventId}`)
    const bobPage = await bob.open(`/events/${eventId}`)
    await expect(alicePage.getByTestId('event-name')).toHaveText('Weekend away', { timeout: PAGE_LOAD_TIMEOUT })
    await expect(bobPage.getByTestId('event-name')).toHaveText('Weekend away', { timeout: PAGE_LOAD_TIMEOUT })
    // Bob's app has heard he is an admin before he goes offline
    await expect(bobPage.getByLabel('1 unread')).toBeVisible({ timeout: 30_000 })
    await alice.goOffline()
    await bob.goOffline()

    await renameEvent(alicePage, 'Beach weekend')
    await renameEvent(bobPage, 'Mountain weekend')
    await setEventDates(bobPage, start, end)

    // Alice's title lands first; Bob's, made without seeing it, replaces it
    await alice.goOnline()
    await expect(alicePage.getByTestId('pending-changes-pill')).toHaveCount(0, { timeout: 30_000 })
    await bob.goOnline()
    await expect(bobPage.getByTestId('pending-changes-pill')).toHaveCount(0, { timeout: 30_000 })

    for (const page of [alicePage, bobPage]) {
      await expect(page.getByTestId('event-name')).toHaveText('Mountain weekend', { timeout: 30_000 })
      await expect(page.getByTestId('event-dates')).toContainText(start.shortDate)
    }

    // The notice names the event as Alice knew it
    await alicePage.getByRole('button', { name: 'Notifications' }).click()
    await expect(alicePage.getByText('Bob changed Beach weekend after you')).toBeVisible({ timeout: 30_000 })
    await expect(alicePage.getByText('Your name was “Beach weekend”.')).toBeVisible()
  }
)
