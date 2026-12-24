// What several simulations share: comparing objects, finding lists, and
// doing what a user does
import { readFileSync } from 'node:fs'
import type { StoredCommand } from '@/api/commandDb'
import type { PoolObject, PoolTaskList } from '@/types/pool'
import type { SimClient } from './client'

// How long the app may take to show an edit once the network is quiet
const EDIT_SHOWN_MS = 1_000

export function byKey(objects: { objectType: string; id: string }[]): string[] {
  return objects.map((object) => JSON.stringify(object)).sort()
}

export function picked<T>(items: T[], pick: number): T | undefined {
  if (items.length === 0) {
    return undefined
  }
  return items[pick % items.length]
}

export function listsIn(
  objects: PoolObject[],
  workspaceId: string
): PoolTaskList[] {
  return objects
    .filter(
      (object): object is PoolTaskList => object.objectType === 'taskList'
    )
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
    client.run(() => void client.app.taskLists.createTaskList(name))
  )
}

// A tap's promise, which the app's components catch: the store shows a
// refusal itself
export function tap(action: () => Promise<unknown>): void {
  action().catch(() => {})
}

// Waits until `done` holds, for at most EDIT_SHOWN_MS
export async function until(
  done: () => boolean | Promise<boolean>
): Promise<void> {
  const started = Date.now()
  while (!(await done()) && Date.now() - started < EDIT_SHOWN_MS) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// Runs from frontend/, as every vitest config here does
export function minimumSupportedVersion(): number {
  const source = readFileSync(
    `${process.cwd()}/../backend/app/client_protocol.rb`,
    'utf8'
  )
  return Number(/MIN_SUPPORTED_VERSION = (\d+)/.exec(source)![1])
}
