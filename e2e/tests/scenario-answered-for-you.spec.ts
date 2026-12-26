import type { Page } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, createDatedEvent, offsetDate } from '../helpers'

async function expectAttending(page: Page, count: number): Promise<void> {
  const section = page.getByTestId('rsvp-section')
  await expect(section.getByText(`Attending (${count})`, { exact: true })).toBeVisible({
    timeout: pageLoadTimeout(),
  })
}

// The server keeps one response per person, so Bob's gets the id of Alice's.
// Only the first tab sends: the second has to hear what became of its response.
for (const tabs of [1, 2]) {
  test(
    `someone responds for a member who responded offline, with ${tabs} tab(s) open: they're listed once`,
    { tag: ['@SYNC-G-304', '@SYNC-G-901'] },
    async ({ twoClients }) => {
      const { alice, bob } = twoClients
      const eventId = await createDatedEvent(alice.api, 'Camping', offsetDate(10), offsetDate(12))
      const path = `/events/${eventId}/rsvp`

      let page = await bob.open(path)
      await expectAttending(page, 1)
      if (tabs === 2) {
        page = await bob.context.newPage()
        await page.goto(path)
        await expectAttending(page, 1)
      }
      await bob.goOffline()
      await page.getByTestId('rsvp-attend').click()
      await expectAttending(page, 2)

      const answered = await alice.api.post(`${API_BASE}/api/events/${eventId}/attendances`, {
        data: { status: 'declined', user_id: bob.userId },
      })
      expect(answered.ok()).toBe(true)
      await bob.goOnline()

      await expect(page.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
      // Once this shows, everything before it has arrived too
      const renamed = await alice.api.put(`${API_BASE}/api/events/${eventId}`, {
        data: { name: 'Camping trip' },
      })
      expect(renamed.ok()).toBe(true)
      await expect(page.getByTestId('event-name')).toHaveText('Camping trip', { timeout: 30_000 })
      await expect(page.getByTestId('rsvp-attend')).toHaveAttribute('aria-pressed', 'true')
      await expectAttending(page, 2)
    }
  )
}
