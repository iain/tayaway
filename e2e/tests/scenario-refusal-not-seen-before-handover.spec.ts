import { test, expect, pageLoadTimeout } from '../fixtures'
import {
  API_BASE,
  addTaskItem,
  createTaskList,
  getTestSession,
  newApiContext,
} from '../helpers'
import { listCard, listItem, renameListItem, storedText } from '../scenarios'

test(
  '[SYNC-S-029] a refusal nobody has seen when the session ends: the partner who signs in next sees none of it, and is told it was discarded',
  { tag: ['@SYNC-G-601', '@SYNC-G-106', '@SYNC-G-103'] },
  async ({ playwright, twoClients }, testInfo) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await alice.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    await alice.goOffline()
    await renameListItem(phone, 'Camping', 'Tent', 'Big tent')

    const deleted = await bob.api.delete(`${API_BASE}/api/task-lists/${listId}`)
    expect(deleted.ok()).toBe(true)

    // The refusal arrives and sits in the sync panel, which Alice never opens
    await alice.goOnline()
    await expect(phone.getByTestId('pending-changes-pill')).toHaveText(
      /1 change couldn't be saved/,
      { timeout: 30_000 }
    )

    // Her session ends from a laptop, and the phone is handed to a partner
    const laptop = await newApiContext(playwright)
    await getTestSession(laptop, alice.email, 'Alice')
    const revoked = await laptop.delete(`${API_BASE}/api/auth/sessions`)
    expect(revoked.ok()).toBe(true)
    await phone.reload()
    await expect(phone).toHaveURL(/\/login/, { timeout: pageLoadTimeout() })

    // The partner signs in on the phone with their own login link
    const suffix = `${testInfo.workerIndex}-${Date.now()}`
    const partnerEmail = `partner-refusal-${suffix}@example.com`
    const partnerApi = await newApiContext(playwright)
    await getTestSession(partnerApi, partnerEmail, 'Partner')
    const link = await partnerApi.post(`${API_BASE}/api/test/login-link`, {
      data: { email: partnerEmail },
    })
    expect(link.ok()).toBe(true)
    // The link names the frontend's usual address, not the one under test
    const { pathname, search } = new URL((await link.json()).loginLink)
    await phone.goto(pathname + search)
    await phone.getByTestId('confirm-login').click()
    await expect(phone.getByTestId('page-title')).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    await expect(
      phone.getByText(
        "1 change that couldn't be saved for the account previously signed in on this device was discarded unseen."
      )
    ).toBeVisible()

    // Nothing of Alice's refusal is listed, now or after a reload
    await expect(phone.getByTestId('pending-changes-pill')).toHaveCount(0)
    expect(await storedText(phone)).not.toContain('Big tent')
    await phone.reload()
    await expect(phone.getByTestId('page-title')).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    await expect(phone.getByTestId('pending-changes-pill')).toHaveCount(0)
    expect(await storedText(phone)).not.toContain('Big tent')
    await expect(listCard(phone, 'Camping')).toHaveCount(0)

    await laptop.dispose()
    await partnerApi.dispose()
  }
)
