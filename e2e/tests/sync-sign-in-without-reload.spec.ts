// Requires Chromium: the passkey comes from CDP's virtual authenticator
import { test, expect, type Page } from '@playwright/test'
import {
  PAGE_LOAD_TIMEOUT,
  createTaskList,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'
import { listCard } from '../scenarios'

async function addPasskey(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  })
  await page.getByRole('button', { name: 'Add passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Passkey name')).toBeVisible({ timeout: 15_000 })
  await dialog.getByLabel('Passkey name').fill('Phone')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).not.toBeVisible()
}

async function listNames(page: Page): Promise<string[]> {
  const names = await page.getByTestId('task-list-card').locator('h2').allTextContents()
  return names.map((name) => name.trim()).sort()
}

test(
  'someone signing in with a passkey after another user signed out, without a reload, starts as a reload would',
  { tag: ['@SYNC-G-115'] },
  async ({ page, playwright }, testInfo) => {
    test.slow()
    const suffix = `${testInfo.workerIndex}-${Date.now()}`
    const aliceApi = await newApiContext(playwright)
    const partnerApi = await newApiContext(playwright)
    const alice = await getTestSession(aliceApi, `alice-switch-${suffix}@example.com`, 'Alice')
    const partner = await getTestSession(partnerApi, `partner-switch-${suffix}@example.com`, 'Partner')
    await createTaskList(aliceApi, await getWorkspaceId(aliceApi), 'Alice groceries')
    await createTaskList(partnerApi, await getWorkspaceId(partnerApi), 'Partner chores')

    // The partner keeps a passkey on this phone
    await setupAuthenticatedPage(page, partner.token)
    await page.goto('/settings/login')
    await expect(page.getByRole('heading', { name: 'Passkeys' })).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await addPasskey(page)

    // Alice uses the app, then signs out
    await setupAuthenticatedPage(page, alice.token)
    await page.goto('/tasks')
    await expect(listCard(page, 'Alice groceries')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await page.evaluate(() => {
      ;(window as unknown as { sameDocument: boolean }).sameDocument = true
    })
    await page.getByTestId('user-menu-button').click()
    await page.getByTestId('log-out-button').click()
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })

    // The partner signs in with the passkey, in the same document: Chrome's
    // virtual authenticator answers the login page's passkey autofill
    // without a click, so clicking the button raced it
    await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 })
    await page.getByRole('link', { name: 'Tasks' }).first().click()
    await expect(listCard(page, 'Partner chores')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(listCard(page, 'Alice groceries')).toHaveCount(0)
    expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(true)
    const withoutReload = await listNames(page)

    await page.reload()
    await expect(listCard(page, 'Partner chores')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    expect(await listNames(page)).toEqual(withoutReload)

    await aliceApi.dispose()
    await partnerApi.dispose()
  }
)
