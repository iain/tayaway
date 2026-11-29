import { getStorageMarker, setStorageMarker } from '@/api/commandDb'

// SYNC-G-105: ask for durable storage, know when offline changes are at
// risk, and notice when the platform deleted what was stored.

export interface StorageHealth {
  // Whether the browser promised not to evict storage; null if it can't say
  persisted: boolean | null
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
const MARKER_KEY = 'tayaway_storage_marker'

export async function checkStorage(): Promise<StorageHealth> {
  const storage =
    typeof navigator !== 'undefined' ? navigator.storage : undefined
  let persisted: boolean | null = null
  if (storage?.persist) {
    persisted = (await storage.persisted?.()) || (await storage.persist())
  }

  let atRisk = false
  if (storage?.estimate) {
    const { quota } = await storage.estimate()
    atRisk = quota !== undefined && quota < AT_RISK_QUOTA_BYTES
  }

  const remembered = localStorage.getItem(MARKER_KEY)
  const stored = await getStorageMarker().catch(() => undefined)
  const lost = remembered !== null && stored === undefined
  const marker = stored ?? remembered ?? crypto.randomUUID()
  try {
    if (stored !== marker) await setStorageMarker(marker)
  } catch {
    atRisk = true
  }
  localStorage.setItem(MARKER_KEY, marker)

  return { persisted, atRisk, lost }
}
