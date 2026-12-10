// Generated histories of a scope on the server, each commit reaching the
// pool as the WebSocket store hands it over: the commit's changes, or a
// reset to everything. The next message may come before the pool is done
// with the last. Whenever the app could look, between any two tasks, the
// scope must be as the server had it at one commit, never part of one.
import { beforeEach, describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { createPinia, setActivePinia } from 'pinia'
import { Scope } from '@/api/scope'
import { makeEvent } from '@/test/factories'
import { useObjectPoolStore } from './objectPool'

const RUNS = Number(process.env.POOL_RUNS ?? 40)
const SCOPE = Scope.workspace('ws-1')
const IDS = 700

type Commit = {
  // Ids to create, or to update or delete if they exist
  touched: number[]
  deletes: boolean
  delivery: 'merge' | 'reset'
  // Tasks that run before the next message arrives
  pause: number
}

const commitArb: fc.Arbitrary<Commit> = fc.record({
  touched: fc.array(fc.nat({ max: IDS - 1 }), { maxLength: 30 }),
  deletes: fc.boolean(),
  delivery: fc.constantFrom<Commit['delivery']>('merge', 'reset'),
  pause: fc.nat({ max: 4 }),
})

function stamp(version: number): string {
  return new Date(Date.UTC(2026, 0, 1) + version * 1000).toISOString()
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

// The server's scope as `id@version` lines
function describeServer(server: Map<string, number>): string {
  return [...server]
    .map(([id, version]) => `${id}@${stamp(version)}`)
    .sort()
    .join('\n')
}

function describePool(): string {
  return useObjectPoolStore()
    .serverObjectsIn(SCOPE)
    .map((object) => `${object.id}@${object.updatedAt}`)
    .sort()
    .join('\n')
}

describe('the object pool over generated server histories', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('[SYNC-G-307 property] [SYNC-G-311 property] shows a scope only as the server had it at one commit, whatever size its messages and however fast they come', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: 600 }),
        fc.array(commitArb, { maxLength: 8 }),
        async (initial, commits) => {
          setActivePinia(createPinia())
          const pool = useObjectPoolStore()
          const server = new Map<string, number>()
          let version = 0
          for (let index = 0; index < initial; index++) {
            version += 1
            server.set(`evt-${index}`, version)
          }
          const states = [describePool()]
          const violations: string[] = []
          let seen = 0
          const look = (): void => {
            const shown = states.indexOf(describePool(), seen)
            if (shown === -1) {
              violations.push(`after ${states.length - 1} messages`)
            } else {
              seen = shown
            }
          }
          const reset = (): void => {
            const objects = [...server].map(([id, at]) =>
              makeEvent({ id, updatedAt: stamp(at) })
            )
            pool.applyUpdate(SCOPE, { kind: 'replace', objects })
          }

          states.push(describeServer(server))
          reset()
          look()
          for (const commit of commits) {
            version += 1
            const changed: string[] = []
            const deleted: string[] = []
            for (const index of new Set(commit.touched)) {
              const id = `evt-${index}`
              if (server.has(id) && commit.deletes) {
                server.delete(id)
                deleted.push(id)
              } else {
                server.set(id, version)
                changed.push(id)
              }
            }
            states.push(describeServer(server))
            if (commit.delivery === 'reset') {
              reset()
            } else {
              pool.applyUpdate(SCOPE, {
                kind: 'merge',
                objects: changed.map((id) =>
                  makeEvent({ id, updatedAt: stamp(version) })
                ),
                deleted: deleted.map((id) => ({ objectType: 'event', id })),
              })
            }
            look()
            for (let task = 0; task < commit.pause; task++) {
              await nextTask()
              look()
            }
          }
          for (let task = 0; task < 10; task++) {
            await nextTask()
            look()
          }

          expect(violations).toEqual([])
          expect(describePool()).toBe(describeServer(server))
        }
      ),
      { numRuns: RUNS }
    )
  }, 120_000)
})
