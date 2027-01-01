import { vi } from 'vitest'

// fake-indexeddb does all its work with setImmediate, looked up at each use
const runSoon = globalThis.setImmediate
let databaseTasks = 0
globalThis.setImmediate = ((...args: Parameters<typeof runSoon>) => {
  databaseTasks++
  return runSoon(...args)
}) as typeof setImmediate

// A turn without database work can still be between two steps of it
const QUIET_TURNS = 5

// Waits until the app has nothing left to do by itself: no database work,
// module still loading or timer of 0 ms. Unlike a pause of some milliseconds,
// that doesn't depend on how busy the computer is. Timers set for later don't
// count, nor does what never answers.
export async function untilQuiet(): Promise<void> {
  let quietTurns = 0
  while (quietTurns < QUIET_TURNS) {
    const before = databaseTasks
    await vi.dynamicImportSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => runSoon(resolve))
    if (databaseTasks === before) {
      quietTurns++
    } else {
      quietTurns = 0
    }
  }
}
