import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, createBareEvent } from '../helpers'
import { openSyncPanel, renameEvent, setRole } from '../scenarios'

test(
  '[SYNC-S-009] a change made offline that a changed rule now refuses: it is undone, and the user is told which change and why',
  { tag: ['@SYNC-G-601', '@SYNC-G-603'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const eventId = await createBareEvent(alice.api, 'Weekend away')
    await setRole(alice.api, workspaceId, bob.userId, 'admin')

    const phone = await bob.open(`/events/${eventId}`)
    await expect(phone.getByTestId('event-name')).toHaveText('Weekend away', { timeout: PAGE_LOAD_TIMEOUT })
    // Bob's app has heard he is an admin before he goes offline
    await expect(phone.getByLabel('1 unread')).toBeVisible({ timeout: 30_000 })
    await bob.goOffline()
    await renameEvent(phone, 'Mountain weekend')

    // While Bob is away, Alice takes his admin role
    await setRole(alice.api, workspaceId, bob.userId, 'member')

    await bob.goOnline()
    await expect(phone.getByTestId('event-name')).toHaveText('Weekend away', { timeout: 30_000 })
    await expect(phone.getByTestId('pending-changes-pill')).toHaveText(/1 change couldn't be saved/, {
      timeout: 30_000,
    })
    const panel = await openSyncPanel(phone)
    await expect(panel).toContainText(
      "Changed event “Mountain weekend” couldn't be saved: Only whoever created this, or a workspace admin, can do that."
    )

    // Nobody else ever sees the rejected change
    const laptop = await alice.open(`/events/${eventId}`)
    await expect(laptop.getByTestId('event-name')).toHaveText('Weekend away', { timeout: PAGE_LOAD_TIMEOUT })
  }
)
