import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList, getTestSession, newApiContext, setupAuthenticatedPage } from '../helpers'

function shoppingList(page: Page) {
  return page.getByTestId('task-list-card').filter({ hasText: 'Shopping' })
}

function item(page: Page, content: string) {
  return shoppingList(page).getByTestId('task-item-row').filter({ hasText: content })
}

async function addItem(page: Page, content: string): Promise<void> {
  const input = shoppingList(page).getByPlaceholder('Add an item...')
  await input.fill(content)
  await input.press('Enter')
  await expect(item(page, content)).toBeVisible()
}

async function expectAlicesChanges(page: Page): Promise<void> {
  await expect(item(page, 'Milk').getByTestId('task-item-content')).toHaveAttribute('data-completed', 'true', {
    timeout: 30_000,
  })
  await expect(item(page, 'Apples')).toBeVisible({ timeout: 30_000 })
}

test('[SYNC-S-022] session expires with changes queued: they wait for the next sign-in, then reach the other member', async ({
  playwright,
  twoClients,
}) => {
  const { alice, bob, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Shopping')
  await addTaskItem(alice.api, listId, 'Milk')

  const phone = await alice.open('/tasks')
  await expect(item(phone, 'Milk')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await alice.goOffline()
  await item(phone, 'Milk').getByRole('checkbox').check()
  await addItem(phone, 'Apples')

  // While the phone is offline, Alice ends her other sessions from a laptop
  const laptop = await newApiContext(playwright)
  await getTestSession(laptop, alice.email, 'Alice')
  const revoked = await laptop.delete(`${API_BASE}/api/auth/sessions`)
  expect(revoked.ok()).toBe(true)

  await alice.goOnline()
  await expect(phone.getByTestId('kept-changes')).toContainText('2 unsent changes are kept', {
    timeout: 30_000,
  })

  const signedIn = await getTestSession(laptop, alice.email, 'Alice')
  await setupAuthenticatedPage(phone, signedIn.token)
  await expectAlicesChanges(await alice.open('/tasks'))

  const home = await bob.open('/tasks')
  await expectAlicesChanges(home)
  await laptop.dispose()
})
