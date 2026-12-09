import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, addTaskItem, createDatedEvent, createTaskList, offsetDate } from '../helpers'
import { storedText } from '../scenarios'

test(
  '[SYNC-S-016] first open on a new device from a link to one event: the event shows first, and lists still on their way say so',
  { tag: ['@SYNC-G-204', '@SYNC-G-205', '@SYNC-G-206'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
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
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    // The rest of the workspace waits until the test lets it through
    let release: () => void = () => {}
    const rest = new Promise<void>((resolve) => (release = resolve))
    let held = 0
    await bob.page.routeWebSocket(/\/ws/, (client) => {
      const server = client.connectToServer()
      client.onMessage((message) => server.send(message))
      server.onMessage(async (message) => {
        const text = message.toString()
        const restOfWorkspace = text.includes('"scope":"workspace:') && !text.includes('"complete":false')
        if (restOfWorkspace) {
          held++
          await rest
        }
        client.send(text)
      })
    })

    // A new phone: nothing stored, opened from the link
    const phone = await bob.open(`/events/${eventId}`)
    await expect(phone.getByRole('heading', { name: 'Lake weekend' })).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect.poll(() => held).toBeGreaterThan(0)
    // What the event needs came with it
    await expect.poll(() => storedText(phone)).toContain('Firewood')
    await phone.getByRole('link', { name: 'Tasks' }).first().click()
    await expect(phone.getByTestId('task-lists-loading')).toBeVisible()

    release()
    await expect(phone.getByTestId('task-lists-loading')).toBeHidden({ timeout: 30_000 })
    await expect(
      phone.getByTestId('task-list-card').filter({ hasText: 'Camping' }).getByTestId('task-item-row')
    ).toHaveText(/Tent/)
  }
)
