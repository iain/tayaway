// Who changed what, as the real server tells the real client
import { describe, expect, it } from 'vitest'
import { SimClient } from './client'
import { api, signUp } from './server'

describe('attribution', () => {
  it("[SYNC-G-1004] names the member behind another member's change, live and in a catch-up", async () => {
    const owner = await signUp()
    const other = await signUp()
    await api(owner.user, 'POST', '/test/add-member', {
      email: other.user.email,
      workspace_id: owner.workspaceId,
    })
    const live = crypto.randomUUID()
    const missed = crypto.randomUUID()
    for (const id of [live, missed]) {
      await api(owner.user, 'POST', '/task-lists', {
        id,
        name: 'Groceries',
        workspace_id: owner.workspaceId,
      })
    }
    // The other member's device numbers its changes, as every client does
    const device = crypto.randomUUID()
    const fromDevice = (mutation: number) => ({
      'Sync-Client-ID': device,
      'Sync-Mutation-ID': String(mutation),
    })
    const client = await SimClient.start(owner.user)
    await client.transport.deliverAll()

    await api(
      other.user,
      'PUT',
      `/task-lists/${live}`,
      { name: 'Shopping' },
      fromDevice(1)
    )
    client.transport.expectPush()
    await client.transport.deliverAll()
    expect(client.app.websocket.changedBy[live]?.userId).toBe(other.user.id)

    // Missed while the app was closed, so the next start catches up on it.
    // Closed once the pool cache has written behind, as a user's would be
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    client.transport.kill()
    await api(
      other.user,
      'PUT',
      `/task-lists/${missed}`,
      { name: 'Market' },
      fromDevice(2)
    )
    await client.crash()
    await client.transport.deliverAll()
    expect(client.app.websocket.changedBy[missed]?.userId).toBe(other.user.id)
  })
})
