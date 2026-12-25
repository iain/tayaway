// What several simulations share: comparing objects, finding lists, and
// doing what a user does
import * as fc from 'fast-check'
import type { StoredCommand } from '@/api/commandDb'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import type { SimClient } from './client'

// How long the app may take to take something in once the network is quiet:
// it shows a tap once it has stored its command, which under load takes a
// while
const TAKEN_IN_MS = 1_000

// Room for a failure to shrink, also when a replay runs one history
const EXTRA_RUNS = 5

function limitMs(runs: number, runTimeoutMs: number): number {
  return (runs + EXTRA_RUNS) * runTimeoutMs
}

// How a property runs its histories, and how a failure is replayed (see
// doc/sync/test-framework.md). Shrinking a failure can take long, and stops
// before the test times out (see simTimeout), which would hide the failure.
export function simOptions(runs: number, runTimeoutMs: number) {
  let seed: number | undefined
  if (process.env.SIM_SEED) {
    seed = Number(process.env.SIM_SEED)
  }
  return {
    numRuns: runs,
    plugins: [
      fc.timeout(runTimeoutMs),
      fc.interruptAfterTimeLimit(limitMs(runs, runTimeoutMs), {
        failOnInterrupt: true,
      }),
    ],
    seed,
    path: process.env.SIM_PATH,
    endOnFailure: process.env.SIM_SHRINK === '0',
  }
}

// The timeout of a test that runs a property with simOptions
export function simTimeout(runs: number, runTimeoutMs: number): number {
  return limitMs(runs, runTimeoutMs) + runTimeoutMs
}

export function byKey(objects: { objectType: string; id: string }[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

export function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

export function taskListsOf(objects: PoolObject[]): PoolTaskList[] {
  return objects.filter(
    (object): object is PoolTaskList => object.objectType === 'taskList'
  )
}

export function listsIn(
  objects: PoolObject[],
  workspaceId: string
): PoolTaskList[] {
  return taskListsOf(objects)
    .filter((list) => list.workspaceId === workspaceId)
    .sort((a, b) => a.id.localeCompare(b.id))
}

export function bodyOf(command: StoredCommand): { id?: string; name?: string } {
  return (command.body ?? {}) as { id?: string; name?: string }
}

// The id the app gives what `fn` creates: the first it draws, before its
// first await
export function idDrawnBy(fn: () => void): string {
  const draw = crypto.randomUUID.bind(crypto)
  let drawn = ''
  crypto.randomUUID = () => {
    const id = draw()
    if (drawn === '') {
      drawn = id
    }
    return id
  }
  try {
    fn()
  } finally {
    crypto.randomUUID = draw
  }
  return drawn
}

// The id of the list a tap creates
export function idOfCreate(client: SimClient, name: string): string {
  return idDrawnBy(() =>
    client.run(() => tap(() => client.app.taskLists.createTaskList(name)))
  )
}

// A tap's promise, which the app's components catch: the store shows a
// refusal itself
export function tap(action: () => Promise<unknown>): void {
  action().catch(() => {})
}

// Waits until `done` holds, for at most TAKEN_IN_MS
export async function until(
  done: () => boolean | Promise<boolean>
): Promise<void> {
  const started = Date.now()
  while (!(await done()) && Date.now() - started < TAKEN_IN_MS) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
