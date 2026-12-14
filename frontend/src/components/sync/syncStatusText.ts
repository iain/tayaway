import type { ConnectionQuality, SyncDiagnostics } from '@/stores/syncStatus'

// The words the sync status panel uses for what it shows

export function connectionLabel(connection: ConnectionQuality): string {
  if (connection === 'offline') {
    return 'Offline'
  } else if (connection === 'degraded') {
    return 'Connection is poor'
  } else {
    return 'Connected'
  }
}

export function describeChange(change: {
  label: string | null
  method: string
}): string {
  const what = change.label ?? 'change'
  if (change.method === 'POST') {
    return `New ${what}`
  } else if (change.method === 'DELETE') {
    return `Deleted ${what}`
  } else {
    return `Changed ${what}`
  }
}

export function changeState(change: {
  state: string
  stuck: boolean
  held: boolean
  contested?: boolean
}): string {
  if (change.held) {
    return 'can still be undone'
  } else if (change.contested) {
    return 'not certain until saved'
  } else if (change.stuck) {
    return 'not getting through, still trying'
  } else if (change.state === 'queued') {
    return 'waiting to be sent'
  } else {
    return 'being saved'
  }
}

export function progressText(progress: {
  done: number
  total: number
}): string {
  return `Sending ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`
}

// What the user copies into a bug report (SYNC-G-1105): readable, and only
// what the diagnostics hold, never the content of a change
export function diagnosticsText(diagnostics: SyncDiagnostics): string {
  return JSON.stringify(diagnostics, null, 2)
}
