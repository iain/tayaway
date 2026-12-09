import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, createDatedEvent, offsetDate } from '../helpers'
import { openSyncPanel } from '../scenarios'

test('[SYNC-S-026] offline delete rejected: the event comes back, with an explanation', async ({ twoClients }) => {
  const { alice, bob } = twoClients
  const eventId = await createDatedEvent(alice.api, 'Lake weekend', offsetDate(10), offsetDate(12))

  // The dev server can't serve a page's code offline, as the production
  // build's precache would, so the events page is opened once first
  const phone = await alice.open('/events')
  await phone.getByRole('main').getByText('Lake weekend').click()
  await expect(phone).toHaveURL(new RegExp(`/events/${eventId}$`), { timeout: PAGE_LOAD_TIMEOUT })
  await expect(phone.getByRole('heading', { name: 'Lake weekend' })).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await alice.goOffline()
  await phone.getByRole('button', { name: 'Delete event' }).click()
  await phone.getByRole('dialog').getByRole('button', { name: 'Delete event' }).click()
  await expect(phone).toHaveURL(/\/events$/)
  await expect(phone.getByRole('main').getByText('Lake weekend')).toHaveCount(0)

  // Meanwhile Bob files an expense on it, so it can't be deleted any more
  const expense = await bob.api.post(`${API_BASE}/api/expenses`, {
    data: {
      event_id: eventId,
      description: 'Firewood',
      amount: 12,
      start_date: offsetDate(10),
      end_date: offsetDate(12),
      user_id: alice.userId,
    },
  })
  expect(expense.ok()).toBe(true)

  await alice.goOnline()
  await expect(phone.getByRole('main').getByText('Lake weekend')).toBeVisible({ timeout: 30_000 })
  await expect(phone.getByTestId('pending-changes-pill')).toHaveText(/1 change couldn't be saved/, {
    timeout: 30_000,
  })
  const panel = await openSyncPanel(phone)
  await expect(panel).toContainText('There are expenses or settlements for this event')
})
