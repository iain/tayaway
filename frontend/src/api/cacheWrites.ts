// The writes to the pool cache, one at a time in the order they were asked
// for: a write that fails is known before the next one stores a cursor, and
// a workspace opened from the cache waits for those made as it was left. A
// module of its own, as the sync store reads the cache and the persistence
// that writes it reads the store.
let lastWrite: Promise<void> = Promise.resolve()

// `work` handles its own failures
export function writeInOrder(work: () => Promise<void>): void {
  lastWrite = lastWrite.then(work)
}

export function writesDone(): Promise<void> {
  return lastWrite
}
