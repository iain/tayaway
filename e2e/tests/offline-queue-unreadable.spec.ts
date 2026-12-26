import type { Page } from '@playwright/test'
import { test, expect, pageLoadTimeout } from '../fixtures'
import { addTaskItem, createTaskList } from '../helpers'
import { listItem } from '../scenarios'

// As a newer version of the app would leave it, which this one can't open
async function makeQueueUnreadable(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open('tayaway-command-queue', 99)
        opening.onsuccess = () => {
          opening.result.close()
          resolve()
        }
        opening.onerror = () => reject(opening.error)
      })
  )
}

test(
  "a device that can't read the unsent changes: reloading is tried first, then signing out deletes them",
  { tag: ['@SYNC-G-105', '@SYNC-G-106'] },
  async ({ twoClients }) => {
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')
    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({
      timeout: pageLoadTimeout(),
    })
    await phone.getByTestId('user-menu-button').waitFor()

    await makeQueueUnreadable(phone)

    const closed = phone.getByRole('dialog', {
      name: "Your changes can't be saved",
    })
    await expect(closed).toBeVisible()
    await expect(closed.getByRole('button', { name: 'Reload' })).toBeFocused()
    await closed.getByRole('button', { name: 'Reload' }).click()

    const unreadable = phone.getByRole('dialog', {
      name: "Can't read your saved changes",
    })
    await expect(unreadable).toBeVisible({ timeout: pageLoadTimeout() })
    phone.once('dialog', (question) => question.accept())
    await unreadable.getByRole('button', { name: 'Sign out' }).click()

    await expect(phone).toHaveURL(/\/login/, { timeout: pageLoadTimeout() })
    await expect(phone.getByRole('dialog')).toHaveCount(0)
    const versions = await phone.evaluate(async () =>
      (await indexedDB.databases()).filter(({ version }) => version === 99)
    )
    expect(versions).toEqual([])
  }
)
