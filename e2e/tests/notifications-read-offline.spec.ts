import { test, expect } from '../fixtures'
import { API_BASE, PAGE_LOAD_TIMEOUT } from '../helpers'
import type { APIRequestContext } from '@playwright/test'
import { setRole } from '../scenarios'

async function unreadOnServer(api: APIRequestContext): Promise<number> {
  const response = await api.get(`${API_BASE}/api/notifications`)
  const body = (await response.json()) as { objects: { objectType: string; readAt: string | null }[] }
  return body.objects.filter((object) => object.objectType === 'notification' && object.readAt === null).length
}

// Marking notifications read is a change like any other: it waits in the
// queue offline instead of being undone
test(
  '[SYNC-G-706] notifications marked read offline stay read, and are read on the server once back online',
  { tag: ['@SYNC-G-101'] },
  async ({ twoClients }) => {
    const { alice, bob, workspaceId } = twoClients
    const phone = await bob.open('/')
    await expect(phone.getByTestId('page-title')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await setRole(alice.api, workspaceId, bob.userId, 'admin')
    await expect(phone.getByLabel('1 unread')).toBeVisible({ timeout: 30_000 })

    await bob.goOffline()
    await phone.getByRole('button', { name: 'Notifications' }).click()
    // Silencing a kind changes settings, which go straight to the server
    await phone.getByRole('button', { name: 'More actions' }).click()
    const silence = phone.getByRole('menuitem', { name: /Stop sending me these/ })
    await expect(silence).toBeDisabled()
    await expect(silence).toContainText('Changing notification settings needs a connection.')
    await phone.keyboard.press('Escape')
    await phone.getByRole('button', { name: 'Mark all read' }).click()
    await expect(phone.getByLabel(/\d+ unread/)).toHaveCount(0)
    await expect(phone.getByTestId('pending-changes-pill')).toBeVisible()
    expect(await unreadOnServer(bob.api)).toBe(1)

    await bob.goOnline()
    await expect.poll(() => unreadOnServer(bob.api), { timeout: 30_000 }).toBe(0)
    await expect(phone.getByTestId('pending-changes-pill')).toBeHidden({ timeout: 30_000 })
    await expect(phone.getByLabel(/\d+ unread/)).toHaveCount(0)
  }
)
