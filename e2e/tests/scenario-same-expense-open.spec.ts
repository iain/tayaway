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
