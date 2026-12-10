// What a client reports about sync health, as the real server keeps it
import { describe, expect, it } from 'vitest'
import { SimClient } from './client'
import { api, signUp } from './server'

type StoredReport = {
  kind: string
  details: Record<string, unknown>
  protocol: number
}

describe('sync health reports', () => {
  it('[SYNC-G-1101] [SYNC-G-1102] [SYNC-G-1107] gets a rejection to the server, without what the user typed', async () => {
    const { user, workspaceId } = await signUp()
    const id = crypto.randomUUID()
    await api(user, 'POST', '/task-lists', {
      id,
      name: 'Groceries',
      workspace_id: workspaceId,
    })
    const client = await SimClient.start(user)
    await client.transport.deliverAll()

    const secret = 'x'.repeat(5_000) + 'secret'
    // Storing the change can outlast the transport's quiet window, so
    // deliver until it has been answered
    let settled = false
    void client
      .run(() =>
        client.app.commandQueue.enqueue('PUT', `/task-lists/${id}`, {
          name: secret,
        })
      )
      .catch(() => {})
      .finally(() => (settled = true))
    while (!settled) {
      await client.transport.deliverAll()
    }
    expect(client.app.commandQueue.rejections).toHaveLength(1)
    const { flushSyncReports } = await import('@/api/syncReporter')
    void client.run(() => flushSyncReports(undefined))
    await client.transport.deliverAll()

    const { reports } = await api<{ reports: StoredReport[] }>(
      user,
      'GET',
      '/test/sync-reports'
    )
    expect(reports).toEqual([
      expect.objectContaining({
        kind: 'rejection',
        details: expect.objectContaining({ method: 'PUT', status: 400 }),
        protocol: 3,
      }),
    ])
    expect(JSON.stringify(reports)).not.toContain('secret')
  })
})
