import type { Page } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, createDatedEvent, getObjectByType, offsetDate } from '../helpers'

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

test("a chore a member takes offline, right after responding, stays theirs when someone responds for them", async ({
  twoClients,
}) => {
  const { alice, bob } = twoClients
  const eventId = await createDatedEvent(alice.api, 'Camping', offsetDate(10), offsetDate(12))
  const roster = await alice.api.post(`${API_BASE}/api/chore-rosters`, { data: { event_id: eventId } })
  const rosterId = getObjectByType((await roster.json()).objects, 'choreRoster')!.id
  const chore = await alice.api.post(`${API_BASE}/api/chore-rosters/${rosterId}/chores`, {
    data: { name: 'Cooking', people_per_day: 1 },
  })
  expect(chore.ok()).toBe(true)

  const phone = await bob.open(`/events/${eventId}/chores`)
  const tabs = phone.getByTestId('event-tabs')
  await expect(phone.getByRole('button', { name: 'Assign someone' }).first()).toBeVisible({
    timeout: pageLoadTimeout(),
  })
  await tabs.getByRole('link', { name: 'RSVP' }).click()
  await expectAttending(phone, 1)
  await bob.goOffline()
  await phone.getByTestId('rsvp-attend').click()
  await expectAttending(phone, 2)
  await tabs.getByRole('link', { name: 'Chores' }).click()
  await phone.getByRole('button', { name: 'Assign someone' }).first().click()
  await phone.getByRole('button', { name: /^Assign (Bob|You)/ }).click()

  const answered = await alice.api.post(`${API_BASE}/api/events/${eventId}/attendances`, {
    data: { status: 'going', user_id: bob.userId },
  })
  expect(answered.ok()).toBe(true)
  await bob.goOnline()
  await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })

  const laptop = await alice.open(`/events/${eventId}/chores`)
  await expect(laptop.getByRole('button', { name: /^Bob/ })).toBeVisible({ timeout: pageLoadTimeout() })
})

test('a chore given offline to a guest stays theirs when someone else adds the same guest', async ({
  twoClients,
}) => {
  const { alice, bob } = twoClients
  const addGuest = (eventId: string, guest: object) =>
    alice.api.post(`${API_BASE}/api/events/${eventId}/attendances`, { data: { status: 'going', ...guest } })
  const earlierId = await createDatedEvent(alice.api, 'Skiing', offsetDate(5), offsetDate(6))
  const guestId = crypto.randomUUID()
  expect((await addGuest(earlierId, { guest: { id: guestId, name: 'Emma' } })).ok()).toBe(true)
  const eventId = await createDatedEvent(alice.api, 'Camping', offsetDate(10), offsetDate(12))
  const roster = await alice.api.post(`${API_BASE}/api/chore-rosters`, { data: { event_id: eventId } })
  const rosterId = getObjectByType((await roster.json()).objects, 'choreRoster')!.id
  const chore = await alice.api.post(`${API_BASE}/api/chore-rosters/${rosterId}/chores`, {
    data: { name: 'Cooking', people_per_day: 1 },
  })
  expect(chore.ok()).toBe(true)

  const going = await bob.api.post(`${API_BASE}/api/events/${eventId}/attendances`, { data: { status: 'going' } })
  expect(going.ok()).toBe(true)

  const phone = await bob.open(`/events/${eventId}/chores`)
  const tabs = phone.getByTestId('event-tabs')
  await expect(phone.getByRole('button', { name: 'Assign someone' }).first()).toBeVisible({
    timeout: pageLoadTimeout(),
  })
  await tabs.getByRole('link', { name: 'RSVP' }).click()
  await expectAttending(phone, 2)
  await bob.goOffline()
  await phone.getByTestId('rsvp-add-guest').click()
  await phone.getByRole('dialog', { name: 'Add a guest' }).getByRole('button', { name: 'Emma' }).click()
  await phone.getByTestId('guest-save').click()
  await expect(phone.getByTestId('attendance-guest-row').filter({ hasText: 'Emma' })).toBeVisible()
  await tabs.getByRole('link', { name: 'Chores' }).click()
  await phone.getByRole('button', { name: 'Assign someone' }).first().click()
  await phone.getByRole('button', { name: /^Assign Emma/ }).click()

  expect((await addGuest(eventId, { guest_id: guestId })).ok()).toBe(true)
  await bob.goOnline()
  await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })

  const laptop = await alice.open(`/events/${eventId}/chores`)
  await expect(laptop.getByRole('button', { name: /^Emma/ })).toBeVisible({ timeout: pageLoadTimeout() })
})
