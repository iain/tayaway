// The largest messages the server sends, against the real server: neither
// side limits a socket message (protocol-websocket allows 2^63 bytes,
// browsers set none), so what counts is that a large one arrives and is
// applied whole (SYNC-G-114)
import { describe, expect, it } from 'vitest'
import { Scope } from '@/api/scope'
import { SimClient } from './client'
import { api, scopeState, signUp } from './server'

const LISTS = 2_000
// The server's limit on a task list's name, in four-byte characters
const LONGEST_NAME = '😀'.repeat(255)
const BATCH = 50

describe('large messages', () => {
  it('[SYNC-G-114] loads a workspace whose first load is megabytes, every object whole', async () => {
    const { user, workspaceId } = await signUp()
    for (let start = 0; start < LISTS; start += BATCH) {
      await Promise.all(
        Array.from({ length: BATCH }, (_, offset) =>
          api(user, 'POST', '/task-lists', {
            id: crypto.randomUUID(),
            name: longest(`${start + offset} `),
            workspace_id: workspaceId,
          })
        )
      )
    }

    const client = await SimClient.start(user)

    const scope = Scope.workspace(workspaceId)
    const server = await scopeState(user, scope)
    expect(server.filter((o) => o.objectType === 'taskList')).toHaveLength(
      LISTS
    )
    const held = client.app.pool.serverObjectsIn(scope)
    expect(JSON.stringify(held).length).toBeGreaterThan(1_000_000)
    expect(byKey(held)).toEqual(byKey(server))
  }, 120_000)
})

// The longest name the server takes, starting with `prefix`: 255
// characters, not UTF-16 units
function longest(prefix: string): string {
  return Array.from(prefix + LONGEST_NAME)
    .slice(0, 255)
    .join('')
}

function byKey(objects: { objectType: string; id: string }[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}
