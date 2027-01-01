import type { Browser, Page } from '@playwright/test'
import { test, expect, impair, type Impairment } from '../fixtures'
import {
  PAGE_LOAD_TIMEOUT,
  createTaskList,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'
import { addListItem, deleteList, listCard, listsOnServer } from '../scenarios'

async function device(
  browser: Browser,
  token: string,
  impairment: Impairment | null,
  seed: number
): Promise<Page> {
  const context = await browser.newContext()
  if (impairment) {
    await impair(context, impairment, seed)
  }
  const page = await context.newPage()
  await setupAuthenticatedPage(page, token)
  await page.goto('/tasks')
  return page
}

test(
  '[SYNC-S-031] deleted on the phone while the laptop missed it: once both are quiet the list is gone from both, and stays gone',
  { tag: ['@SYNC-G-303', '@SYNC-G-301', '@SYNC-G-902'] },
  async ({ browser, playwright, impairment }, testInfo) => {
    test.slow()
    const api = await newApiContext(playwright)
    const me = await getTestSession(
      api,
      `phone-and-laptop-${testInfo.workerIndex}-${Date.now()}@example.com`,
      'Dana'
    )
    const workspaceId = await getWorkspaceId(api)
    await createTaskList(api, workspaceId, 'Groceries')

    const seed = 31 + testInfo.retry
    const phone = await device(browser, me.token, impairment, seed)
    const laptop = await device(browser, me.token, impairment, seed + 1)
    for (const page of [phone, laptop]) {
      await expect(listCard(page, 'Groceries')).toBeVisible({
        timeout: PAGE_LOAD_TIMEOUT,
      })
    }
    // The laptop hears nothing of what follows, then or on the way back
    await addListItem(phone, 'Groceries', 'Oat milk')
    await expect(listCard(laptop, 'Groceries')).toContainText('Oat milk', {
      timeout: 30_000,
    })
    await laptop.context().setOffline(true)

    await deleteList(phone, 'Groceries')
    await expect.poll(() => listsOnServer(api, workspaceId), { timeout: 30_000 }).toEqual([])

    await laptop.context().setOffline(false)
    await expect(listCard(laptop, 'Groceries')).toHaveCount(0, {
      timeout: 30_000,
    })

    // Quiet on both: nothing brings it back, not even a fresh start
    await laptop.reload()
    await phone.reload()
    for (const page of [phone, laptop]) {
      await expect(page.getByTestId('page-title')).toBeVisible({
        timeout: PAGE_LOAD_TIMEOUT,
      })
      await expect(listCard(page, 'Groceries')).toHaveCount(0)
    }
    expect(await listsOnServer(api, workspaceId)).toEqual([])

    for (const page of [phone, laptop]) {
      await page.context().close()
    }
    await api.dispose()
  }
)
