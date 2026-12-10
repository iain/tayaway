import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, createBareEvent, futureCalendarDate } from '../helpers'
import { renameEvent, setEventDates, setRole } from '../scenarios'

test(
  'two people offline change different fields of an event, and both changes survive the later sync',
  { tag: ['@SYNC-G-502'] },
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
    await setEventDates(bobPage, start, end)

    await alice.goOnline()
    await expect(alicePage.getByTestId('pending-changes-pill')).toHaveCount(0, { timeout: 30_000 })
    await bob.goOnline()
    await expect(bobPage.getByTestId('pending-changes-pill')).toHaveCount(0, { timeout: 30_000 })

    for (const page of [alicePage, bobPage]) {
      await expect(page.getByTestId('event-name')).toHaveText('Beach weekend', { timeout: 30_000 })
      await expect(page.getByTestId('event-dates')).toContainText(start.shortDate)
    }
  }
)
