// What the stores tell each other about syncing: what each applied protocol 3
// message confirmed, for the command queue to end pending changes
// (SYNC-G-403), which cursors are no longer to be used, for the cache, and
// which profile changes the server accepted, for what isn't in the pool. A
// module of its own keeps them from importing each other.
import type { StoredCommand } from '@/api/commandDb'

export interface SyncApplied {
  scope: string
  // The listening client's mutations the message includes
  confirmedMutations: number[]
  // Whether it replaced the whole scope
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

// A scope has to load whole again: its stored cursor would skip that, once
// the app starts or the workspace opens from the cache
type CursorListener = (serverScope: string) => void

const cursorListeners = new Set<CursorListener>()

export function onCursorDropped(listener: CursorListener): () => void {
  cursorListeners.add(listener)
  return () => cursorListeners.delete(listener)
}

export function emitCursorDropped(serverScope: string): void {
  for (const listener of cursorListeners) {
    listener(serverScope)
  }
}

export function emitSyncApplied(event: SyncApplied): void {
  for (const listener of listeners) {
    listener(event)
  }
}

export type SentChange = Pick<StoredCommand, 'method' | 'path' | 'body'>

type AcceptedListener = (change: SentChange) => void

const acceptedListeners = new Set<AcceptedListener>()

export function onProfileChangeAccepted(
  listener: AcceptedListener
): () => void {
  acceptedListeners.add(listener)
  return () => acceptedListeners.delete(listener)
}

export function emitProfileChangeAccepted(change: SentChange): void {
  for (const listener of acceptedListeners) {
    listener(change)
  }
}
