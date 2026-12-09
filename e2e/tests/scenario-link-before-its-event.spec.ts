import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, createDatedEvent, offsetDate } from '../helpers'

test(
  '[SYNC-S-017] a link to an expense whose event this device lacks: it waits for the event instead of showing the expense without it or saying it is not there',
  { tag: ['@SYNC-G-205', '@SYNC-G-1009'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob } = twoClients
    const phone = await bob.open('/events')
    await expect(phone.getByTestId('page-title')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    // From here, live updates about the new event wait on the socket
    let release: () => void = () => {}
    const later = new Promise<void>((resolve) => (release = resolve))
    let held = 0
    await phone.routeWebSocket(/\/ws/, (client) => {
      const server = client.connectToServer()
      client.onMessage((message) => server.send(message))
      server.onMessage(async (message) => {
        const text = message.toString()
        if (text.includes('Lake weekend')) {
          held++
          await later
        }
        client.send(text)
      })
    })
    await phone.reload()
    await expect(phone.getByTestId('page-title')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    const eventId = await createDatedEvent(alice.api, 'Lake weekend', offsetDate(10), offsetDate(12))
    const expense = await alice.api.post(`${API_BASE}/api/expenses`, {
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
    await expect.poll(() => held).toBeGreaterThan(0)

    // The link, as a notification would open it
    await phone.evaluate((path) => {
      history.pushState({}, '', path)
      dispatchEvent(new PopStateEvent('popstate'))
    }, `/events/${eventId}/expenses`)
    await expect(phone.getByText('Loading…')).toBeVisible()
    await expect(phone.getByText('Event not found')).toHaveCount(0)
    await expect(phone.getByTestId('expense-row')).toHaveCount(0)

    release()
    await expect(phone.getByTestId('expense-row').filter({ hasText: 'Firewood' })).toBeVisible({ timeout: 30_000 })
    await expect(phone.getByTestId('event-name')).toHaveText('Lake weekend')
  }
)
