import { test, expect, pageLoadTimeout } from '../fixtures'
import { API_BASE, createDatedEvent, getObjectByType, offsetDate } from '../helpers'

test(
  "fixing an expense's description keeps the amount someone else corrected while the editor was open",
  { tag: ['@SYNC-G-502'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob } = twoClients
    const day = offsetDate(10)
    const eventId = await createDatedEvent(alice.api, 'Camping', day, day)
    const created = await alice.api.post(`${API_BASE}/api/expenses`, {
      data: { event_id: eventId, description: 'Hotl', amount: 50, start_date: day, end_date: day },
    })
    const expenseUrl = `${API_BASE}/api/expenses/${getObjectByType((await created.json()).objects, 'expense')!.id}`

    const page = await bob.open(`/events/${eventId}/expenses`)
    const row = page.getByTestId('expense-row')
    await expect(row).toContainText('50.00', { timeout: pageLoadTimeout() })
    await row.getByRole('button', { name: 'Edit expense' }).click()
    await expect(page.getByTestId('expense-amount-input')).toHaveValue('50.00')

    expect((await alice.api.put(expenseUrl, { data: { amount: 80 } })).ok()).toBe(true)
    await expect(row).toContainText('80.00', { timeout: 30_000 })

    await page.getByTestId('expense-description-input').fill('Hotel')
    for (const step of ['details', 'dates', 'people']) {
      await test.step(step, () => page.getByTestId('submit-button').click())
    }
    await expect(page.getByTestId('submit-button')).toBeHidden()

    await expect(row).toContainText('Hotel')
    await expect(page.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(row).toContainText('80.00')
  }
)

test(
  'joining an expense offline keeps the share someone else changed meanwhile',
  { tag: ['@SYNC-G-503'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob } = twoClients
    const day = offsetDate(10)
    const eventId = await createDatedEvent(alice.api, 'Camping', day, day)
    const going = await bob.api.post(`${API_BASE}/api/events/${eventId}/attendances`, { data: { status: 'going' } })
    expect(going.ok()).toBe(true)
    const created = await alice.api.post(`${API_BASE}/api/expenses`, {
      data: {
        event_id: eventId,
        description: 'Hotel',
        amount: 90,
        start_date: day,
        end_date: day,
        participants: [{ user_id: alice.userId, factor: 1 }],
      },
    })
    const expenseUrl = `${API_BASE}/api/expenses/${getObjectByType((await created.json()).objects, 'expense')!.id}`

    const page = await bob.open(`/events/${eventId}/expenses`)
    const row = page.getByTestId('expense-row')
    await expect(row).toContainText('90.00', { timeout: pageLoadTimeout() })
    await bob.goOffline()
    await row.getByRole('button', { name: 'Edit expense' }).click()
    await page.getByTestId('submit-button').click()
    await page.getByTestId('submit-button').click()
    await page.getByTestId(`participant-${bob.userId}`).locator('input').check()
    await page.getByTestId('submit-button').click()
    await expect(page.getByTestId('submit-button')).toBeHidden()

    const doubled = await alice.api.put(expenseUrl, {
      data: { participants: [{ user_id: alice.userId, factor: 2 }] },
    })
    expect(doubled.ok()).toBe(true)
    await bob.goOnline()
    await expect(page.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })

    await page.reload()
    await expect(row).toContainText('90.00', { timeout: pageLoadTimeout() })
    await row.click()
    await expect(row).toContainText('60.00')
    await expect(row).toContainText('30.00')
  }
)
