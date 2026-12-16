import { test, expect, type Browser, type Page } from '@playwright/test'
import {
  PAGE_LOAD_TIMEOUT,
  createTaskList,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'
import { addListItem, listItem } from '../scenarios'

async function device(browser: Browser, token: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await setupAuthenticatedPage(page, token)
  await page.goto('/tasks')
  return page
}

test(
  "a change on one of a user's devices reaches their others, open or offline at the time",
  { tag: ['@SYNC-G-902'] },
  async ({ browser, playwright }, testInfo) => {
    test.slow()
    const api = await newApiContext(playwright)
    const me = await getTestSession(
      api,
      `two-devices-${testInfo.workerIndex}-${Date.now()}@example.com`,
      'Dana'
    )
    await createTaskList(api, await getWorkspaceId(api), 'Groceries')

    const phone = await device(browser, me.token)
    const laptop = await device(browser, me.token)
    const tablet = await device(browser, me.token)
    for (const page of [phone, laptop, tablet]) {
      await expect(page.getByTestId('task-list-card')).toHaveCount(1, {
        timeout: PAGE_LOAD_TIMEOUT,
      })
    }
    await tablet.context().setOffline(true)

    await addListItem(phone, 'Groceries', 'Oat milk')

    await expect(listItem(laptop, 'Groceries', 'Oat milk')).toBeVisible({
      timeout: 30_000,
    })
    await tablet.context().setOffline(false)
    await expect(listItem(tablet, 'Groceries', 'Oat milk')).toBeVisible({
      timeout: 30_000,
    })

    for (const page of [phone, laptop, tablet]) {
      await page.context().close()
    }
    await api.dispose()
  }
)
