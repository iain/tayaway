import { BEING_CLEARED, STORAGE_NAMES } from '@/api/storageNames'

// Whose the persisted queue and cache are. The tabs share the storage and
// another one may have signed out or signed someone else in, so it is read
// afresh each time. Unlike the cached user it has no TTL: IndexedDB survives
// the auth cache expiring, so the marker must too, or a new login would
// inherit another user's state.

// Null for nobody's, and BEING_CLEARED while a tab is clearing it
export function storageOwner(): string | null {
  return localStorage.getItem(STORAGE_NAMES.queueOwnerKey)
}

// Signing out leaves the storage nobody's, or being cleared while another tab
// is still at it. An expired session keeps the unsent changes in it.
export function storageIsKept(): boolean {
  const owner = storageOwner()
  return owner !== null && owner !== BEING_CLEARED
}

// Only for whoever signs in: writing it for a user another tab signed out or
// replaced would take the storage back from the current one
export function claimStorage(userId: string): void {
  localStorage.setItem(STORAGE_NAMES.queueOwnerKey, userId)
}

// Right before clearing it, which also clears this
export function markStorageBeingCleared(): void {
  localStorage.setItem(STORAGE_NAMES.queueOwnerKey, BEING_CLEARED)
}
