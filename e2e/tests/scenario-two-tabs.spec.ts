import type { Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT, createTaskList, getObjectsByType } from '../helpers'
import { addListItem, listCard } from '../scenarios'

async function shownItems(page: Page): Promise<string[]> {
  const contents = await listCard(page, 'Groceries').getByTestId('task-item-content').allInnerTexts()
  return contents.map((content) => content.trim()).sort()
}

test('[SYNC-S-010] two tabs open: changes made in both while offline are each applied once, and both tabs agree', async ({
  twoClients,
}) => {
  const { alice, workspaceId } = twoClients
  const listId = await createTaskList(alice.api, workspaceId, 'Groceries')
  async function itemsOnServer(): Promise<string[]> {
    const response = await alice.api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
    const items = getObjectsByType((await response.json()).objects, 'taskItem') as unknown as {
      taskListId: string
      content: string
    }[]
    return items
      .filter((item) => item.taskListId === listId)
      .map((item) => item.content)
      .sort()
  }

  const first = await alice.open('/tasks')
  const second = await alice.context.newPage()
  await second.goto('/tasks')
  for (const tab of [first, second]) {
    await expect(listCard(tab, 'Groceries')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
  }

  await alice.goOffline()
  const expected: string[] = []
  for (let i = 0; i < 3; i++) {
    for (const [name, tab] of [
      ['first', first],
      ['second', second],
    ] as const) {
      const content = `${name} tab ${i}`
      expected.push(content)
      await addListItem(tab, 'Groceries', content)
    }
  }
  await alice.goOnline()

  await expect.poll(itemsOnServer, { timeout: 30_000 }).toEqual(expected.sort())
  for (const tab of [first, second]) {
    await expect.poll(() => shownItems(tab), { timeout: 30_000 }).toEqual(expected.sort())
    await expect(tab.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
  }
  expect(await itemsOnServer()).toEqual(expected.sort())
})
