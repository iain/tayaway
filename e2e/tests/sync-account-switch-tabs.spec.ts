import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '@playwright/test'
import {
  API_BASE,
  PAGE_LOAD_TIMEOUT,
  createTaskList,
  getTestSession,
  getWorkspaceId,
  newApiContext,
  setupAuthenticatedPage,
} from '../helpers'
import { isApiRequest } from '../fixtures'
import { listCard } from '../scenarios'

// Well under the 30 seconds after which the server closes an ended
// session's socket: a tab has to notice by itself
const NOTICE_TIMEOUT = 8_000

async function openTasks(page: Page, listName: string): Promise<void> {
  await page.goto('/tasks')
  await expect(listCard(page, listName)).toBeVisible({
    timeout: PAGE_LOAD_TIMEOUT,
  })
}

async function signInByLink(
  page: Page,
  api: APIRequestContext,
  email: string
): Promise<void> {
  const response = await api.post(`${API_BASE}/api/test/login-link`, {
    data: { email },
  })
  const { loginLink } = await response.json()
  const { pathname, search } = new URL(loginLink)
  await page.goto(pathname + search)
  await page.getByTestId('confirm-login').click()
  await expect(page).not.toHaveURL(/\/auth\/verify/, {
    timeout: PAGE_LOAD_TIMEOUT,
  })
}

test.describe('an account change in one tab', () => {
  let aliceApi: APIRequestContext
  let first: Page
  let second: Page

  test.beforeEach(async ({ context, playwright }) => {
    test.slow()
    aliceApi = await newApiContext(playwright)
    const { token } = await getTestSession(
      aliceApi,
      `alice-tabs-${test.info().workerIndex}-${Date.now()}@example.com`,
      'Alice'
    )
    await createTaskList(
      aliceApi,
      await getWorkspaceId(aliceApi),
      'Alice groceries'
    )
    first = await context.newPage()
    second = await context.newPage()
    await setupAuthenticatedPage(first, token)
    await openTasks(first, 'Alice groceries')
    await openTasks(second, 'Alice groceries')
  })

  test.afterEach(async () => {
    await aliceApi.dispose()
  })

  test('signs the other tab out too', { tag: ['@SYNC-G-106'] }, async () => {
    await first.getByTestId('user-menu-button').click()
    await first.getByTestId('log-out-button').click()
    await expect(first).toHaveURL(/\/login/)

    await expect(second).toHaveURL(/\/login$/, { timeout: NOTICE_TIMEOUT })
  })

  test(
    'starts the other tab again as the new user',
    { tag: ['@SYNC-G-106'] },
    async ({ playwright }) => {
      const partnerApi = await newApiContext(playwright)
      const email = `partner-tabs-${test.info().workerIndex}-${Date.now()}@example.com`
      await getTestSession(partnerApi, email, 'Partner')
      await createTaskList(
        partnerApi,
        await getWorkspaceId(partnerApi),
        'Partner chores'
      )

      await signInByLink(first, partnerApi, email)

      await expect(listCard(second, 'Partner chores')).toBeVisible({
        timeout: NOTICE_TIMEOUT,
      })
      await expect(listCard(second, 'Alice groceries')).toHaveCount(0)
      await partnerApi.dispose()
    }
  )

  test(
    'tells both tabs that their session has ended',
    { tag: ['@SYNC-G-108'] },
    async ({ context }) => {
      // The first tab finds out by itself, and the second from the first: its
      // own requests wait, or it could find out before the first does
      let letSecondAsk: () => void = () => {}
      const firstKnows = new Promise<void>((resolve) => (letSecondAsk = resolve))
      await second.route(isApiRequest, async (route) => {
        await firstKnows
        await route.continue().catch(() => {})
      })
      const secondStartsAgain = second.waitForEvent('framenavigated', {
        timeout: PAGE_LOAD_TIMEOUT,
      })
      // Awaited below; a step failing before that has to report itself
      secondStartsAgain.catch(() => {})
      await context.addCookies([
        {
          name: 'session_token',
          value: 'ended',
          domain: 'localhost',
          path: '/',
        },
      ])
      await first.getByRole('link', { name: 'Events' }).first().click()
      await first.evaluate(() => window.dispatchEvent(new Event('offline')))
      await first.evaluate(() => window.dispatchEvent(new Event('online')))

      await secondStartsAgain
      letSecondAsk()

      for (const page of [first, second]) {
        await expect(page).toHaveURL(/reason=session_revoked/, {
          timeout: PAGE_LOAD_TIMEOUT,
        })
        await expect(page.getByText('Your session has ended')).toBeVisible()
      }
    }
  )
})
