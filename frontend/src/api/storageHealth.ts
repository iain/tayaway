import { getStorageMarker, setStorageMarker } from '@/api/commandDb'
import { STORAGE_NAMES } from '@/api/storageNames'

// SYNC-G-105: ask for durable storage, know when offline changes are at
// risk, and notice when the platform deleted what was stored.

export interface StorageHealth {
  // Offline changes may not survive (can't write, or a tiny quota, as in
  // private browsing)
  atRisk: boolean
  // Storage was deleted since the last start: unsent changes may be lost
  lost: boolean
}

// Quotas this small are what private browsing gives
const AT_RISK_QUOTA_BYTES = 120e6

// The same random marker is kept in localStorage and in IndexedDB. Losing
// the IndexedDB one while localStorage still has it means the database was
// deleted under us. (An expired session clears localStorage but keeps the
// database, so the other direction is harmless.)
// Stryker disable next-line StringLiteral: any key works, as long as it is the same one
const MARKER_KEY = STORAGE_NAMES.storageMarkerKey

export async function checkStorage(): Promise<StorageHealth> {
  // Missing outside secure contexts and in older browsers
  const storage = navigator.storage as StorageManager | undefined
  void askToPersist(storage)

  let atRisk = false
  if (storage?.estimate) {
    const { quota } = await storage.estimate()
    // Stryker disable next-line ConditionalExpression: an undefined quota is less than nothing
    atRisk = quota !== undefined && quota < AT_RISK_QUOTA_BYTES
  }

  const remembered = localStorage.getItem(MARKER_KEY)
  let readable = true
  let stored: string | undefined
  try {
    stored = await getStorageMarker()
  } catch {
    readable = false
  }
  let lost = false
  if (readable) {
    lost = remembered !== null && stored === undefined
    const marker = stored ?? remembered ?? crypto.randomUUID()
    const kept = await keepMarker(marker, stored)
    atRisk = atRisk || !kept
  } else {
    // A database that can't be read says nothing about what it held
    atRisk = true
  }

  return { atRisk, lost }
}

// Not waited for: Firefox answers once the user has, and the checks can't
async function askToPersist(storage: StorageManager | undefined) {
  try {
    if (storage?.persist && !(await storage.persisted?.())) {
      await storage.persist()
    }
  } catch (error) {
    console.warn('Could not ask for persistent storage:', error)
  }
}

// Stores the marker in both places, or in neither: remembering one the
// database doesn't hold would report the database deleted at the next start
async function keepMarker(
  marker: string,
  stored: string | undefined
): Promise<boolean> {
  try {
    if (stored !== marker) await setStorageMarker(marker)
    localStorage.setItem(MARKER_KEY, marker)
    return true
  } catch {
    localStorage.removeItem(MARKER_KEY)
    return false
  }
}
