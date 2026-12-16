// Every protocol version a build of this app may speak, from before
// versioning (0) to the current one, against the real server's gate: the
// app, made to speak that version, comes back online with a change queued.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Scope } from '@/api/scope'
import { PROTOCOL_VERSION } from '@/api/protocolVersion'
import type { PoolTaskList } from '@/types/pool'
import { SimClient } from './client'
import { scopeState, signUp } from './server'

// Runs from frontend/, as every vitest config here does
function minimumSupportedVersion(): number {
  const source = readFileSync(
    `${process.cwd()}/../backend/app/client_protocol.rb`,
    'utf8'
  )
  return Number(/MIN_SUPPORTED_VERSION = (\d+)/.exec(source)![1])
}

// The start at that version runs whole, or dies just before one of its
// first IndexedDB transactions and starts again
const CRASH_POINTS = [null, 0, 1, 2, 3, 4]

function everyVersion(): [number, number | null][] {
  const cases: [number, number | null][] = []
  for (let version = 0; version <= PROTOCOL_VERSION; version += 1) {
    for (const crashAfter of CRASH_POINTS) {
      cases.push([version, crashAfter])
    }
  }
  return cases
}

function speak(version: number): void {
  vi.doMock('@/api/protocolVersion', () => ({ PROTOCOL_VERSION: version }))
}

async function listNames(client: SimClient, workspaceId: string) {
  const server = await scopeState(client.user, Scope.workspace(workspaceId))
  return server
    .filter(
      (object): object is PoolTaskList => object.objectType === 'taskList'
    )
    .map((list) => list.name)
}

async function updateRequired(client: SimClient): Promise<boolean> {
  return client.run(async () => {
    const flow = await import('@/api/updateRequired')
    return flow.updateRequired.value
  })
}

describe('every protocol version', () => {
  afterEach(() => {
    vi.doUnmock('@/api/protocolVersion')
  })

  it.each(everyVersion())(
    '[SYNC-G-802 property] a build speaking protocol %i syncs its queued change, or is told to update and keeps it until it has (crash before transaction %s)',
    async (version, crashAfter) => {
      const { user, workspaceId } = await signUp()
      const client = await SimClient.start(user)
      await client.crash({ blockWrites: true })
      client.run(() => void client.app.taskLists.createTaskList('Queued'))
      await client.transport.quiet()
      expect(await client.storedCommands()).toHaveLength(1)

      speak(version)
      await client.crash({ crashAfter })
      if (client.struck) {
        await client.finishCrash()
      }
      await client.transport.deliverAll()

      if (version >= minimumSupportedVersion()) {
        expect(await updateRequired(client)).toBe(false)
        expect(client.app.commandQueue.pendingCount).toBe(0)
        expect(await listNames(client, workspaceId)).toEqual(['Queued'])
      } else {
        expect(await updateRequired(client)).toBe(true)
        expect(await client.storedCommands()).toHaveLength(1)
        expect(await listNames(client, workspaceId)).toEqual([])

        // The update, then the current build sends it
        vi.doUnmock('@/api/protocolVersion')
        await client.crash()
        expect(client.app.commandQueue.pendingCount).toBe(0)
        expect(await listNames(client, workspaceId)).toEqual(['Queued'])
      }
    },
    30_000
  )
})
