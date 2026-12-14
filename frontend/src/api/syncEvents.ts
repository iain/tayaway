// Tells listeners what each applied protocol 3 sync message confirmed. The
// WebSocket store emits; the command queue listens to end pending changes
// (SYNC-G-403). A module of its own keeps the two stores from importing
// each other.

export interface SyncApplied {
  scope: string
  // The listening client's mutations the message includes
  confirmedMutations: number[]
  // A reset includes everything, so it confirms every mutation in scope
  reset: boolean
  // How far a whole load includes the listening client's mutations
  confirmedUpTo?: number
}

type Listener = (event: SyncApplied) => void

const listeners = new Set<Listener>()

export function onSyncApplied(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitSyncApplied(event: SyncApplied): void {
  for (const listener of listeners) {
    listener(event)
  }
}
