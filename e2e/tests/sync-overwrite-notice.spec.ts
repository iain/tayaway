import { test, expect } from '../fixtures'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  createBareEvent,
  createDatedEvent,
  getObjectByType,
  offsetDate,
} from '../helpers'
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

test(
  "someone is told when their chore note is replaced by one that was being typed already",
  { tag: ['@SYNC-G-408', '@SYNC-G-504'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob } = twoClients
    const day = offsetDate(10)
    const eventId = await createDatedEvent(alice.api, 'Camping', day, day)
    const going = await bob.api.post(
      `${API_BASE}/api/events/${eventId}/attendances`,
      { data: { status: 'going' } }
    )
    expect(going.ok()).toBe(true)
    const roster = await alice.api.post(`${API_BASE}/api/chore-rosters`, {
      data: { event_id: eventId },
    })
    const rosterPath = `${API_BASE}/api/chore-rosters/${
      getObjectByType((await roster.json()).objects, 'choreRoster')!.id
    }`
    const chore = await alice.api.post(`${rosterPath}/chores`, {
      data: { name: 'Cooking', people_per_day: 1 },
    })
    const choreId = getObjectByType((await chore.json()).objects, 'chore')!.id
    const assigned = await alice.api.post(`${rosterPath}/assignments`, {
      data: { chore_id: choreId, user_id: alice.userId, date: day },
    })
    expect(assigned.ok()).toBe(true)

    const alicePage = await alice.open(`/events/${eventId}/chores`)
    const bobPage = await bob.open(`/events/${eventId}/chores`)
    const bobsChip = bobPage.getByRole('button', { name: /^Alice/ })
    await bobsChip.click({ timeout: PAGE_LOAD_TIMEOUT })
    const bobsNote = bobPage.getByLabel('Note (optional)')
    await expect(bobsNote).toHaveValue('')

    await alicePage
      .getByRole('button', { name: /^Alice/ })
      .click({ timeout: PAGE_LOAD_TIMEOUT })
    await alicePage.getByLabel('Note (optional)').fill('Vegan')
    await alicePage.getByLabel('Note (optional)').press('Enter')
    // Bob hasn't typed anything, so he gets to see it
    await expect(bobsNote).toHaveValue('Vegan', { timeout: 30_000 })

    await bobsNote.fill('For eight')
    await alicePage.getByRole('button', { name: /^Alice/ }).click()
    await alicePage.getByLabel('Note (optional)').fill('Vegetarian')
    await alicePage.getByLabel('Note (optional)').press('Enter')
    await expect(
      bobPage.getByRole('button', {
        name: /note: Vegetarian/,
        includeHidden: true,
      })
    ).toBeAttached({ timeout: 30_000 })

    await expect(bobsNote).toHaveValue('For eight')
    await bobsNote.press('Enter')

    await expect(
      alicePage.getByRole('button', { name: /note: For eight/ })
    ).toBeVisible({ timeout: 30_000 })
    await alicePage.getByRole('button', { name: 'Notifications' }).click()
    await expect(
      alicePage.getByText('Your note was “Vegetarian”.')
    ).toBeVisible({ timeout: 30_000 })
  }
)
