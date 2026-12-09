import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList } from '../helpers'
import { addListItem, listItem } from '../scenarios'

const READY = 'All changes are saved, and everything is downloaded.'

// From the user menu, whether or not anything is pending
async function openSyncStatus(page: Page): Promise<Locator> {
  await page.getByTestId('user-menu-button').click()
  await page.getByRole('menuitem', { name: 'Sync status' }).click()
  const panel = page.getByTestId('sync-status-panel')
  await expect(panel).toBeVisible()
  return panel
}

async function closeSyncStatus(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('sync-status-panel')).toBeHidden()
}

test(
  '[SYNC-S-027] ready for a flight: the app says everything is saved and downloaded, or what is still missing',
  { tag: ['@SYNC-G-1009', '@SYNC-G-1003'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(await openSyncStatus(phone)).toContainText(READY, { timeout: 30_000 })
    await closeSyncStatus(phone)

    await bob.goOffline()
    await addListItem(phone, 'Camping', 'Pegs')
    const missing = await openSyncStatus(phone)
    await expect(missing).not.toContainText(READY)
    await expect(missing).toContainText('Not saved yet')
    await expect(missing).toContainText('New task item “Pegs”')
    await expect(missing).toContainText('What you see may be out of date')
    await closeSyncStatus(phone)

    await bob.goOnline()
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(await openSyncStatus(phone)).toContainText(READY, { timeout: 30_000 })
  }
)
