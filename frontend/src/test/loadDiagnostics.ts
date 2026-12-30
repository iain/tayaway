import { openDB } from 'idb'
import { Scope } from '@/api/scope'
import { addRejection, clearAll, type StoredCommand } from '@/api/commandDb'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useSyncStatusStore, type SyncDiagnostics } from '@/stores/syncStatus'
import { stubSynced } from '@/test/stubSynced'
import { useWebSocketStore } from '@/stores/websocket'

// SYNC-G-806: puts the state a bug report's diagnostic snapshot describes
// into the active pinia's stores and the command queue's database, so a
// test can start from it. Call it on fresh stores.
//
// A snapshot holds no change content, so queued and rejected commands get
// an empty body and no optimistic linkage. Attempts and pending
// confirmations aren't stored, so they start from zero, as after a reload.
export async function loadDiagnostics(
  snapshot: SyncDiagnostics
): Promise<void> {
  await clearAll()
  await storeCommands(snapshot)
  for (const rejection of snapshot.rejections) {
    await addRejection({ ...rejection, label: null })
  }

  const socket = useWebSocketStore()
  for (const [name, cursor] of Object.entries(snapshot.cursors)) {
    socket.restoreScope({ scope: scopeNamed(name), cursor })
  }
  socket.syncProblems = snapshot.problems.map((problem) => ({
    ...problem,
    scope: scopeNamed(problem.scope),
  }))
  socket.connectionHistory = snapshot.connectionHistory
  socket.overwrites = snapshot.counts.overwrites
  socket.gitSha = snapshot.gitSha
  socket.lastContactAt = snapshot.lastContactAt
  socket.roundTripMs = snapshot.roundTripMs
  stubSynced(snapshot.hasSynced)
  useObjectPoolStore().corrections = snapshot.counts.corrections

  await useCommandQueueStore().initialize()
  useSyncStatusStore().storageAtRisk = snapshot.storageAtRisk
}

// A snapshot of an older build has the server's name of the user's own scope
function scopeNamed(name: string): Scope {
  if (Scope.isUsersOwn(name)) {
    return Scope.personal()
  } else {
    return Scope.parse(name)!
  }
}

// Written as the queue stores them, in the snapshot's order, with the
// client id and mutation numbers they were sent with
async function storeCommands(snapshot: SyncDiagnostics): Promise<void> {
  const db = await openDB('tayaway-command-queue')
  const numbers = [...snapshot.pending, ...snapshot.rejections].map(
    (command) => command.mutationId ?? 0
  )
  if (snapshot.clientId) {
    await db.put('meta', {
      key: 'client',
      clientId: snapshot.clientId,
      lastMutationId: Math.max(0, ...numbers),
    })
  }
  for (const [index, command] of snapshot.pending.entries()) {
    const row: StoredCommand = {
      id: command.id,
      method: command.method,
      path: command.path,
      body: {},
      createdAt: index + 1,
      seq: index + 1,
      protocolVersion: snapshot.protocolVersion,
    }
    if (command.mutationId !== undefined && snapshot.clientId) {
      row.clientId = snapshot.clientId
      row.mutationId = command.mutationId
    }
    await db.put('commands', row)
  }
  db.close()
}
