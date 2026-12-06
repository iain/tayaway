import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList } from '../helpers'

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

async function expectCombinedList(page: Page): Promise<void> {
  for (const content of ['Milk', 'Bread']) {
    await expect(item(page, content).getByTestId('task-item-content')).toHaveAttribute('data-completed', 'true', {
      timeout: 30_000,
    })
  }
  for (const content of ['Eggs', 'Apples', 'Cheese', 'Butter']) {
    const row = item(page, content).getByTestId('task-item-content')
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(row).not.toHaveAttribute('data-completed', 'true')
  }
  await expect(shoppingList(page).getByTestId('task-item-row')).toHaveCount(6)
}

test('[SYNC-S-001] shopping without signal: both members see the combined list once the phone reconnects', async ({
  twoClients,
}) => {
  const { alice, bob, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Shopping')
  for (const content of ['Milk', 'Bread', 'Eggs']) {
    await addTaskItem(alice.api, listId, content)
  }

  // Alice opens the list at home, then walks into the supermarket
  const phone = await alice.open('/tasks')
  await expect(item(phone, 'Eggs')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await alice.goOffline()

  await item(phone, 'Milk').getByRole('checkbox').check()
  await item(phone, 'Bread').getByRole('checkbox').check()
  await addItem(phone, 'Apples')
  await addItem(phone, 'Cheese')
  await alice.leave()

  // Meanwhile Bob adds an item at home
  const home = await bob.open('/tasks')
  await expect(item(home, 'Eggs')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  await addItem(home, 'Butter')

  // Alice's phone gets signal again
  await alice.goOnline()
  const reconnected = await alice.open('/tasks')

  await expectCombinedList(reconnected)
  await expectCombinedList(home)
})
