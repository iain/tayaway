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
    await client.untilCaughtUp(owner.workspaceId)
    expect(client.app.websocket.changedBy[missed]?.userId).toBe(other.user.id)
  })

  it("[SYNC-G-604] names the member whose change a rejected one didn't see, through a reload and a lost answer", async () => {
    const owner = await signUp('Owner')
    const other = await signUp('Robin')
    await api(owner.user, 'POST', '/test/add-member', {
      email: other.user.email,
      workspace_id: owner.workspaceId,
    })
    const id = crypto.randomUUID()
    await api(owner.user, 'POST', '/task-lists', {
      id,
      name: 'Groceries',
      workspace_id: owner.workspaceId,
    })
    const client = await SimClient.start(owner.user)
    await client.transport.deliverAll()

    // Offline, the owner clears the name they saw; the server will refuse
    // an empty one
    await client.crash({ blockWrites: true })
    await client
      .run(() =>
        client.app.commandQueue.enqueue(
          'PUT',
          `/task-lists/${id}`,
          { name: '' },
          {
            kind: 'update',
            objectType: 'taskList',
            objectId: id,
            pendingId: crypto.randomUUID(),
            base: { name: 'Groceries' },
          }
        )
      )
      .catch(() => {})
    expect(await client.storedCommands()).toHaveLength(1)

    // Meanwhile the other member renames it, from what they saw
    await api(
      other.user,
      'PUT',
      `/task-lists/${id}`,
      { name: 'Shopping' },
      {
        'Sync-Client-ID': crypto.randomUUID(),
        'Sync-Mutation-ID': '1',
        'Sync-Base': encodeURIComponent(
          JSON.stringify({
            objectType: 'taskList',
            objectId: id,
            values: { name: 'Groceries' },
          })
        ),
      }
    )

    // Back online after a reload: the change is sent and refused, and the
    // answer is lost, so it goes again and gets the stored outcome
    await client.crash({ settle: false })
    let dropped = false
    for (let round = 0; round < 200 && !dropped; round++) {
      await client.transport.quiet()
      const refusal = client.transport.pending.find((delivery) =>
        delivery.label.startsWith('PUT /api/task-lists')
      )
      if (refusal) {
        refusal.drop()
        dropped = true
      } else if (client.transport.pending[0]) {
        client.transport.pending[0].deliver()
      } else {
        void client.run(() => client.app.commandQueue.processQueue())
      }
    }
    expect(dropped).toBe(true)
    for (
      let round = 0;
      round < 50 && client.app.commandQueue.rejections.length === 0;
      round++
    ) {
      void client.run(() => client.app.commandQueue.processQueue())
      await client.transport.deliverAll()
    }

    expect(client.app.commandQueue.rejections).toHaveLength(1)
    expect(client.app.commandQueue.rejections[0]!.reason).toContain(
      'Robin changed it first'
    )
  })
})
