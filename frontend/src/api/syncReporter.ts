import { rawApi } from '@/api/client'
import { STORAGE_NAMES } from '@/api/storageNames'

// Sync health reports for operators (SYNC-G-1102): codes and counts only,
// never user content (SYNC-G-1107). Kept in localStorage so they survive
// being offline (and go with the rest at sign-out), sent in batches.

export type SyncReportKind =
  | 'rejection'
  | 'apply_failure'
  | 'divergence'
  | 'stuck'
  | 'storage_lost'
  | 'replay'
  | 'queue'
  | 'unhandled'

interface SyncReport {
  id: string
  kind: SyncReportKind
  details: Record<string, string | number>
}

const STORAGE_KEY = STORAGE_NAMES.syncReportsKey
const MAX_BACKLOG = 200
// The server takes at most this many per call
const BATCH = 50

function backlog(): SyncReport[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as SyncReport[]
  } catch {
    return []
  }
}

function save(reports: SyncReport[]): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(reports.slice(-MAX_BACKLOG))
    )
  } catch (error) {
    // A lost report must not stop what it is about
    console.error('Could not store a sync report:', error)
  }
}

export function reportSyncEvent(
  kind: SyncReportKind,
  details: Record<string, string | number> = {}
): void {
  save([...backlog(), { id: crypto.randomUUID(), kind, details }])
}

// Every tab sends from the same backlog, so one at a time
export async function flushSyncReports(
  clientId: string | undefined
): Promise<void> {
  if (navigator.locks) {
    await navigator.locks.request(
      STORAGE_NAMES.syncReportsLockName,
      { ifAvailable: true },
      async (lock) => {
        if (lock) {
          await sendBatch(clientId)
        }
      }
    )
  } else {
    await sendBatch(clientId)
  }
}

async function sendBatch(clientId: string | undefined): Promise<void> {
  const batch = backlog().slice(0, BATCH)
  if (batch.length === 0) return
  try {
    await rawApi.post(
      '/sync/reports',
      {
        clientId,
        reports: batch.map(({ kind, details }) => ({ kind, details })),
      },
      { silent: true }
    )
    // By id, as the backlog can have changed meanwhile
    const sent = new Set(batch.map(({ id }) => id))
    save(backlog().filter(({ id }) => !sent.has(id)))
  } catch {
    // Offline or refused: try again on the next flush
  }
}
