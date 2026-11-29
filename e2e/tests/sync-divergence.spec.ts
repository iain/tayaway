import { test, expect } from '@playwright/test'
import {
  PAGE_LOAD_TIMEOUT,
  getTestSession,
  setupAuthenticatedPage,
  getWorkspaceId,
  createTaskList,
  addTaskItem,
  createBareEvent,
  newApiContext,
} from '../helpers'

// The client's checksum of a workspace must match the server's for real
// data (SYNC-G-313): a systematic mismatch would reset every client every
// time it checks.
test('[SYNC-G-313] a client in step with the server passes the divergence check', async ({
  page,
  playwright,
}) => {
  const api = await newApiContext(playwright)
  const { token } = await getTestSession(
    api,
    `e2e-divergence-${Date.now().toString(36)}@example.com`,
    'Divergence User'
  )
  const workspaceId = await getWorkspaceId(api)
  const listId = await createTaskList(api, workspaceId, 'Checked list')
  await addTaskItem(api, listId, 'Checked item')
  await createBareEvent(api, 'Checked event')

  const sent: string[] = []
  const received: string[] = []
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => sent.push(String(f.payload)))
    ws.on('framereceived', (f) => received.push(String(f.payload)))
  })
  await setupAuthenticatedPage(page, token)
  await page.goto('/tasks')
  await expect(page.getByText('Checked item')).toBeVisible({
    timeout: PAGE_LOAD_TIMEOUT,
  })

  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pinia = (document.querySelector('#app') as any).__vue_app__.config
      .globalProperties.$pinia
    pinia._s.get('websocket').verifyWorkspace()
  })
  await expect
    .poll(() => received.some((m) => m.includes('"checksum"')))
    .toBe(true)
  await page.waitForTimeout(500)

  const resets = sent.filter(
    (m) =>
      m.includes('"type":"pull"') &&
      m.includes(`"scope":"workspace:${workspaceId}"`) &&
      m.includes('"cursor":null')
  )
  // Only the first pull, from no cursor at all
  expect(resets).toHaveLength(1)
  await api.dispose()
})
