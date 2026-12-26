import { withinLimit } from '@/utils/withinLimit'

// The writes to the pool cache, one at a time in the order they were asked
// for: a write that fails is known before the next one stores a cursor, and
// a workspace opened from the cache waits for those made as it was left. A
// module of its own, as the sync store reads the cache and the persistence
// that writes it reads the store.
let lastWrite: Promise<void> = Promise.resolve()
let isStuck = false

// `work` handles its own failures
export function writeInOrder(work: () => Promise<void>): void {
  lastWrite = lastWrite.then(work)
}

export function writesDone(): Promise<void> {
  return lastWrite
}

// Gives up after `limitMs`, and doesn't wait again until those writes are done
export async function writesDoneWithin(limitMs: number): Promise<void> {
  if (!isStuck) {
    const writes = writesDone()
    isStuck = await withinLimit(
      writes.then(() => false),
      limitMs,
      true
    )
    if (isStuck) {
      void writes.then(() => {
        isStuck = false
      })
    }
  }
}
