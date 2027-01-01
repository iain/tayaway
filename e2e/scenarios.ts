// Steps the sync scenario tests (`[SYNC-S-nnn]`) share: a shopping list as a
// member sees it, and the sync panel that reports what couldn't be saved
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { expect } from './fixtures'
import { API_BASE, goToMonth } from './helpers'

export function listCard(page: Page, name: string): Locator {
  return page.getByTestId('task-list-card').filter({ hasText: name })
}

export function listItem(page: Page, list: string, content: string): Locator {
  return listCard(page, list).getByTestId('task-item-row').filter({ hasText: content })
}

export async function addListItem(page: Page, list: string, content: string): Promise<void> {
  const input = listCard(page, list).getByPlaceholder('Add a task…')
  await input.fill(content)
  await input.press('Enter')
  await expect(listItem(page, list, content)).toBeVisible()
}

export async function renameListItem(page: Page, list: string, from: string, to: string): Promise<void> {
  await listItem(page, list, from).getByTestId('task-item-content').click()
  const sheet = page.getByTestId('task-sheet')
  const input = sheet.getByLabel('Title')
  await input.fill(to)
  await input.press('Enter')
  await input.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(listItem(page, list, to)).toBeVisible()
}

// Opens the sync panel from the pending-changes pill
export async function openSyncPanel(page: Page): Promise<Locator> {
  await page.getByTestId('pending-changes-pill').click()
  const panel = page.getByTestId('sync-status-panel')
  await expect(panel).toBeVisible()
  return panel
}

export async function createList(page: Page, name: string): Promise<void> {
  await page.getByTestId('add-task-list-button').click()
  await page.getByTestId('new-list-name-input').fill(name)
  await page.getByTestId('submit-button').click()
  await expect(listCard(page, name)).toBeVisible()
}

export async function renameList(page: Page, from: string, to: string): Promise<void> {
  await listCard(page, from).getByTestId('list-menu-button').click()
  await listCard(page, from).getByTestId('rename-list-button').click()
  const input = page.getByTestId('rename-list-input')
  await input.fill(to)
  await input.press('Enter')
  await expect(listCard(page, to)).toBeVisible()
}

export async function deleteList(page: Page, name: string): Promise<void> {
  await listCard(page, name).getByTestId('list-menu-button').click()
  await listCard(page, name).getByTestId('delete-list-button').click()
  await expect(listCard(page, name)).toHaveCount(0)
  await closeUndo(page)
}

// A delete is sent once Undo is no longer offered: when its toast closes, or
// after ten seconds
export async function closeUndo(page: Page): Promise<void> {
  const toast = page.getByRole('status').filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) })
  await toast.getByRole('button', { name: 'Close' }).click()
  await expect(toast).toBeHidden()
}

// The names of the workspace's lists on the server
export async function listsOnServer(api: APIRequestContext, workspaceId: string): Promise<string[]> {
  const response = await api.get(`${API_BASE}/api/task-lists?workspace_id=${workspaceId}`)
  expect(response.ok()).toBe(true)
  const body = (await response.json()) as { objects: { objectType: string; name?: string }[] }
  return body.objects.filter((object) => object.objectType === 'taskList').map((list) => list.name ?? '')
}

// Every string the app stored on this device, from IndexedDB and localStorage
export async function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const parts: string[] = [JSON.stringify({ ...localStorage })]
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      for (const store of db.objectStoreNames) {
        const records = await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        parts.push(JSON.stringify(records))
      }
      db.close()
    }
    return parts.join('\n')
  })
}

// Objects show before they are stored, so a test that closes the app or cuts
// it off, and needs them again after that, waits for this first
export async function untilStored(page: Page, text: string, options?: { timeout: number }): Promise<void> {
  await expect.poll(() => storedText(page), options).toContain(text)
}

export async function renameEvent(page: Page, to: string): Promise<void> {
  await page.getByTestId('edit-name-button').locator('..').hover()
  await page.getByTestId('edit-name-button').click()
  const input = page.getByTestId('edit-name-input')
  await input.fill(to)
  await input.press('Enter')
  await expect(page.getByTestId('event-name')).toHaveText(to)
}

// Dates as `futureCalendarDate` gives them
export async function setEventDates(
  page: Page,
  start: { iso: string; monthLabel: string },
  end: { iso: string }
): Promise<void> {
  await page.getByTestId('edit-dates-button').locator('..').hover()
  await page.getByTestId('edit-dates-button').click()
  const dialog = page.getByRole('dialog')
  await goToMonth(dialog, start.monthLabel)
  await page.getByTestId(`calendar-day-${start.iso}`).first().click()
  await page.getByTestId(`calendar-day-${end.iso}`).first().click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).not.toBeVisible()
}

// Gives a member a role, as the workspace's owner would
export async function setRole(
  owner: APIRequestContext,
  workspaceId: string,
  userId: string,
  role: 'admin' | 'member'
): Promise<void> {
  const members = await owner.get(`${API_BASE}/api/members?workspace_id=${workspaceId}`)
  expect(members.ok()).toBe(true)
  const body = (await members.json()) as { objects: { id: string; userId: string }[] }
  const membership = body.objects.find((object) => object.userId === userId)
  const changed = await owner.put(`${API_BASE}/api/members/${membership?.id}`, { data: { role } })
  expect(changed.ok()).toBe(true)
}

// Rewrites a field of the objects this device stored, as a bug or a broken
// disk might; how many records it changed
export async function corruptStored(
  page: Page,
  objectType: string,
  field: string,
  from: string,
  to: string
): Promise<number> {
  return page.evaluate(
    async ({ objectType, field, from, to }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('tayaway-pool-cache')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const store = db.transaction('objects', 'readwrite').objectStore('objects')
      const records = await new Promise<{ objectType: string; data: Record<string, unknown> }[]>((resolve, reject) => {
        const request = store.getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      let changed = 0
      for (const record of records) {
        if (record.objectType === objectType && record.data[field] === from) {
          record.data[field] = to
          store.put(record)
          changed++
        }
      }
      await new Promise((resolve) => (store.transaction.oncomplete = resolve))
      db.close()
      return changed
    },
    { objectType, field, from, to }
  )
}
