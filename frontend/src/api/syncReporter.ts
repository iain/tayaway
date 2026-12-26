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

// Versions of the app before the ids stored them without
function withId(stored: Partial<SyncReport>): SyncReport {
  return { id: crypto.randomUUID(), ...stored } as SyncReport
}

function backlog(): SyncReport[] {
  try {
    const stored = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? '[]'
    ) as Partial<SyncReport>[]
    return stored.map(withId)
  } catch {
    return []
  }
}

function store(reports: SyncReport[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(reports.slice(-MAX_BACKLOG)))
}

function save(reports: SyncReport[]): void {
  try {
    store(reports)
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

// Every tab sends from the same backlog, so one at a time. The others leave it
// to the next flush: waiting ones would pile up behind a suspended tab.
export async function flushSyncReports(
  clientId: string | undefined
): Promise<void> {
  try {
    // Every browser the build targets has Web Locks; see tabCoordinator.ts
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
  } catch {
    // Offline or refused: try again on the next flush
  }
}

async function sendBatch(clientId: string | undefined): Promise<void> {
  const pending = backlog()
  if (pending.length === 0) return
  // With the ids they just got: without those, they'd be sent again each time
  store(pending)
  const batch = pending.slice(0, BATCH)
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
}
