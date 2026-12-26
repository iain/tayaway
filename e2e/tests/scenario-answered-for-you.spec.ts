import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, createDatedEvent, offsetDate } from '../helpers'

// The server keeps one response per person, so Bob's gets the id of Alice's
test(
  "someone responds for a member who responded offline: they're listed once",
  { tag: ['@SYNC-G-304'] },
  async ({ twoClients }) => {
    const { alice, bob } = twoClients
    const eventId = await createDatedEvent(alice.api, 'Camping', offsetDate(10), offsetDate(12))

    const phone = await bob.open(`/events/${eventId}/rsvp`)
    const section = phone.getByTestId('rsvp-section')
    await expect(section.getByText('Attending (1)', { exact: true })).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    await bob.goOffline()
    await phone.getByTestId('rsvp-attend').click()
    await expect(section.getByText('Attending (2)', { exact: true })).toBeVisible()

    const answered = await alice.api.post(`${API_BASE}/api/events/${eventId}/attendances`, {
      data: { status: 'declined', user_id: bob.userId },
    })
    expect(answered.ok()).toBe(true)
    await bob.goOnline()

    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(phone.getByTestId('rsvp-attend')).toHaveAttribute('aria-pressed', 'true')
    await expect(section.getByText('Attending (2)', { exact: true })).toBeVisible()
  }
)
