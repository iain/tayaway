import { test, expect } from '../fixtures'
import { PAGE_LOAD_TIMEOUT, addTaskItem, createTaskList } from '../helpers'
import { addListItem, corruptStored, listItem, openSyncPanel } from '../scenarios'

test(
  '[SYNC-S-018] the app looks wrong: reloading from the server shows what the server has, keeps the unsent change, and the diagnostics hold no content',
  { tag: ['@SYNC-G-804', '@SYNC-G-806', '@SYNC-G-1105'] },
  async ({ twoClients }) => {
    test.slow()
    const { alice, bob, workspaceId } = twoClients
    const listId = await createTaskList(alice.api, workspaceId, 'Camping')
    await addTaskItem(alice.api, listId, 'Tent')

    const phone = await bob.open('/tasks')
    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect.poll(() => corruptStored(phone, 'taskItem', 'content', 'Tent', 'Wrong tent')).toBe(1)
    await phone.reload()
    await expect(listItem(phone, 'Camping', 'Wrong tent')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })

    // A change of Bob's that can't get through yet
    await phone.route('**/api/task-lists/*/items', (route) => route.abort('internetdisconnected'))
    await addListItem(phone, 'Camping', 'Pegs')

    const panel = await openSyncPanel(phone)
    await expect(panel).toContainText('Changes that are not saved yet are kept and sent afterwards.')
    const diagnostics = await panel.getByTestId('diagnostics-preview').textContent()
    expect(diagnostics).not.toContain('Pegs')
    expect(diagnostics).not.toContain('tent')
    await panel.getByTestId('repair').click()

    await expect(listItem(phone, 'Camping', 'Tent')).toBeVisible({ timeout: 30_000 })
    await expect(listItem(phone, 'Camping', 'Wrong tent')).toHaveCount(0)
    await expect(listItem(phone, 'Camping', 'Pegs')).toBeVisible()

    await phone.unrouteAll()
    await expect(phone.getByTestId('pending-changes-pill')).toHaveCount(0, { timeout: 30_000 })
    const home = await alice.open('/tasks')
    await expect(listItem(home, 'Camping', 'Pegs')).toBeVisible({ timeout: PAGE_LOAD_TIMEOUT })
    await expect(listItem(home, 'Camping', 'Tent')).toBeVisible()
  }
)
