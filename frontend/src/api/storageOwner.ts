import { STORAGE_NAMES } from '@/api/storageNames'

// Whose the persisted queue and cache are: the signed-in user's, also after
// their session expired. Read afresh each time, since the tabs share the
// storage and another one may have signed out or signed someone else in.
export function storageOwner(): string | null {
  return localStorage.getItem(STORAGE_NAMES.queueOwnerKey)
}
