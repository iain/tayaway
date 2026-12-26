import { openDB, type IDBPDatabase } from 'idb'
import type { RemovedEntry } from '@/stores/objectPool'
import type { ObjectType, PoolObject } from '@/types/pool'
import type { Scope } from '@/api/scope'
import { STORAGE_NAMES } from '@/api/storageNames'
import { deleteDatabase } from '@/api/deleteDatabase'
import {
  noteQueueClosed,
  noteQueueOpened,
  noteQueueReplaced,
  whenClosed,
} from '@/api/storageClosed'

// What `objectPool.addPending` was given: the changes, and the intent they
// are recomputed from against the latest server state (SYNC-G-404)
export type PendingOverlay = {
  changes: Record<string, unknown>
  intent?: { name: string; args: unknown }
}

// What a command does on screen, for the queue to show it, undo it when the
// server refuses it, and show it again after a restart. Written with the
// command in one go: added later, a send that failed first would leave
// nothing to undo. Must be structured-cloneable: no Vue reactive proxies.
export type OptimisticRef =
  | {
      kind: 'create'
      objectType: ObjectType
      objectId: string
      // What the user saw and where the pool filed it, so the queue can
      // show it again when the pool cache is gone. Absent on rows from
      // before the fields existed.
      object?: PoolObject
      scopes?: Scope[]
    }
  | {
      kind: 'update'
      objectType: ObjectType
      objectId: string
      pendingId: string
      // What the change means and the touched fields as the user saw them
      // (SYNC-G-408), for replay and overwrite detection
      intent?: { name: string; version: number; args: unknown }
      base?: Record<string, unknown>
      // What this device had in those fields, which an editor that stayed
      // open may not have shown. Absent on rows from before the field existed.
      replaced?: Record<string, unknown>
      // The pool's overlay, so the queue can show it again when the pool
      // cache is gone. Absent on rows from before the field existed.
      overlay?: PendingOverlay
    }
  | {
      kind: 'destroy'
      removed: RemovedEntry[]
      // The cache keeps them until the server accepts the deletion. Absent on
      // rows from before it did, whose objects are only here.
      cached?: true
    }

export interface StoredCommand {
  id: string
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  // The workspace the user was in when this command was enqueued. Carried
  // through replay so cross-workspace queued mutations don't get attributed
  // to whatever workspace happens to be active at the moment they go out.
  workspaceId?: string | null
  createdAt: number
  // Tie-breaker for commands enqueued in the same millisecond: createdAt
  // alone would leave their replay order to the random UUID primary key.
  // Session-scoped counter — across restarts createdAt always differs.
  // Absent on rows written before the field existed (sorts as 0).
  seq?: number
  // One ref per pool mutation this command made optimistically. Multi-
  // object flows (add date range = temp object + pending update on the
  // poll) link an array; all of it rolls back as one user change.
  optimistic?: OptimisticRef | OptimisticRef[]
  // The PROTOCOL_VERSION of the build that enqueued this command. A forced
  // update can leave rows written by an older build for the new build to
  // replay; this stamp is what a future migration keys off to translate or
  // drop them. Absent on rows from before the field existed.
  protocolVersion?: number
  // Held back until this time (local clock) so an undo can still cancel
  // it; stored at once so it survives a reload meanwhile (SYNC-G-101).
  notBefore?: number
  // Mutation numbers (doc/sync/protocol-redesign.md, section 3), given on
  // first send by assignMutationId and resent unchanged ever after
  clientId?: string
  mutationId?: number
  // The user who queued it; never sent under anyone else's session
  // (SYNC-G-106, SYNC-G-113). Absent on rows from before the field existed.
  issuerUserId?: string | null
  // Its success depends on a rule across objects (the last spot), so it is
  // shown as not certain until confirmed (SYNC-G-508)
  contested?: boolean
  // When the server failed on it: how many more tries it was given, and when
  // the last of those is due (local clock). Stored, as counting anew at each
  // start could let it hold up later changes for ever.
  serverErrors?: ServerErrors
}

export interface ServerErrors {
  tries: number
  dueAt: number
}

// As the queue handles it; the database adds what orders the rows
export type QueuedCommand = Omit<StoredCommand, 'createdAt' | 'seq'>

// A command the server rejected, kept until the user acknowledges it, with
// its request so it can be retried or copied (OQ-9, SYNC-G-601)
export interface Rejection {
  id: string
  label: string | null
  reason: string
  method: StoredCommand['method']
  path: string
  body?: unknown
  objectType?: string
  objectId?: string
  // The rejected command's number, if it was sent (SYNC-G-1104)
  mutationId?: number
  // Where it was made, and whether it was shown as not certain, so a
  // retry goes the same way
  workspaceId?: string | null
  contested?: boolean
  rejectedAt: number
  // For an update: the fields it changed, as the pool names them, and
  // what they were before, so it can be retried as the same change, and
  // told apart from one made since. Absent on older rejections.
  changes?: Record<string, unknown>
  base?: Record<string, unknown>
  replaced?: Record<string, unknown>
}

// The client's identity and its last mutation number. One record, cleared
// with the queue, so a new queue (sign-out, another user) is a new client.
interface ClientMeta {
  key: 'client'
  clientId: string
  lastMutationId: number
}

// See storageHealth.ts
interface StorageMarker {
  key: 'marker'
  marker: string
}

interface CommandQueueDB {
  commands: {
    key: string
    value: StoredCommand
    indexes: { workspaceId: string }
  }
  meta: {
    key: string
    value: ClientMeta | StorageMarker
  }
  rejections: {
    key: string
    value: Rejection
  }
}

let dbPromise: Promise<IDBPDatabase<CommandQueueDB>> | null = null

function getDb(): Promise<IDBPDatabase<CommandQueueDB>> {
  if (!dbPromise) {
    dbPromise = openQueue()
    dbPromise.then(noteQueueOpened, noteQueueClosed)
  }
  return dbPromise
}

// Async, as opening throws at once where the browser blocks storage
async function openQueue(): Promise<IDBPDatabase<CommandQueueDB>> {
  const queue = await openDB<CommandQueueDB>(STORAGE_NAMES.commandDb, 6, {
    // Brings whatever an older build left to the current shape
    upgrade(db, _oldVersion, _newVersion, transaction) {
      if (!db.objectStoreNames.contains('commands')) {
        db.createObjectStore('commands', { keyPath: 'id' })
      }
      const commands = transaction.objectStore('commands')
      // createdAt: getPendingCommands sorts in memory via byQueueOrder
      // (the index couldn't express the seq tiebreak), so nobody may
      // reach for it and reintroduce random-tie ordering
      for (const dead of ['status', 'createdAt']) {
        if (commands.indexNames.contains(dead)) {
          commands.deleteIndex(dead)
        }
      }
      if (!commands.indexNames.contains('workspaceId')) {
        commands.createIndex('workspaceId', 'workspaceId')
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains('rejections')) {
        db.createObjectStore('rejections', { keyPath: 'id' })
      }
    },
    ...whenClosed(noteQueueClosed),
  })
  try {
    // A damaged one can open and still not be readable
    await queue.count('commands')
  } catch (error) {
    // Else it can't be deleted
    queue.close()
    throw error
  }
  return queue
}

let seqCounter = 0

export async function addCommand(
  command: Omit<QueuedCommand, 'id'>
): Promise<string> {
  const db = await getDb()
  const id = crypto.randomUUID()
  const stored: StoredCommand = {
    ...command,
    id,
    createdAt: Date.now(),
    seq: ++seqCounter,
  }
  await db.add('commands', stored)
  return id
}

// Replay order: enqueue order. See StoredCommand.seq for why createdAt
// alone isn't enough.
export function byQueueOrder(a: StoredCommand, b: StoredCommand): number {
  return a.createdAt - b.createdAt || (a.seq ?? 0) - (b.seq ?? 0)
}

export async function removeCommand(id: string): Promise<void> {
  const db = await getDb()
  await db.delete('commands', id)
}

export async function getPendingCommands(): Promise<StoredCommand[]> {
  const db = await getDb()
  const commands = await db.getAll('commands')
  return commands.sort(byQueueOrder)
}

export async function getPendingCommandsIn(
  workspaceId: string
): Promise<StoredCommand[]> {
  const db = await getDb()
  const commands = await db.getAllFromIndex(
    'commands',
    'workspaceId',
    workspaceId
  )
  return commands.sort(byQueueOrder)
}

export async function getCommand(
  id: string
): Promise<StoredCommand | undefined> {
  const db = await getDb()
  return db.get('commands', id)
}

// Moves when a held command may be sent, as its undo window ends early
export async function setNotBefore(
  id: string,
  notBefore: number
): Promise<void> {
  await setFields(id, { notBefore })
}

export async function setServerErrors(
  id: string,
  serverErrors: ServerErrors
): Promise<void> {
  await setFields(id, { serverErrors })
}

async function setFields(
  id: string,
  fields: Partial<StoredCommand>
): Promise<void> {
  const db = await getDb()
  const tx = db.transaction('commands', 'readwrite')
  const command = await tx.objectStore('commands').get(id)
  if (command) {
    await tx.objectStore('commands').put({ ...command, ...fields })
  }
  await tx.done
}

function newClient(): ClientMeta {
  return { key: 'client', clientId: crypto.randomUUID(), lastMutationId: 0 }
}

// The client ID the tabs of this browser share, made when there is none. In
// one transaction, so tabs that start together get the same one.
export async function ensureClientId(): Promise<string> {
  const db = await getDb()
  const tx = db.transaction('meta', 'readwrite')
  let meta = (await tx.store.get('client')) as ClientMeta | undefined
  if (!meta) {
    meta = newClient()
    // Together, or a failed put would leave tx.done's failure unhandled
    await Promise.all([tx.store.put(meta), tx.done])
  }
  return meta.clientId
}

// Gives a command its mutation numbers if it has none yet, in one
// transaction with the counter, and returns them. Called right before a
// command is first sent, so numbers follow send order: a command held back
// (an undo window) gets its number when it is released.
export async function assignMutationId(
  id: string
): Promise<{ clientId: string; mutationId: number }> {
  const db = await getDb()
  const tx = db.transaction(['commands', 'meta'], 'readwrite')
  const command = await tx.objectStore('commands').get(id)
  if (command?.clientId && command.mutationId) {
    await tx.done
    return { clientId: command.clientId, mutationId: command.mutationId }
  }
  const meta =
    ((await tx.objectStore('meta').get('client')) as ClientMeta | undefined) ??
    newClient()
  meta.lastMutationId += 1
  await tx.objectStore('meta').put(meta)
  if (command) {
    await tx.objectStore('commands').put({
      ...command,
      clientId: meta.clientId,
      mutationId: meta.lastMutationId,
    })
  }
  await tx.done
  return { clientId: meta.clientId, mutationId: meta.lastMutationId }
}

// The client ID, if this queue has one yet
export async function currentClientId(): Promise<string | undefined> {
  const db = await getDb()
  return ((await db.get('meta', 'client')) as ClientMeta | undefined)?.clientId
}

export async function getStorageMarker(): Promise<string | undefined> {
  const db = await getDb()
  return ((await db.get('meta', 'marker')) as StorageMarker | undefined)?.marker
}

export async function setStorageMarker(marker: string): Promise<void> {
  const db = await getDb()
  await db.put('meta', { key: 'marker', marker })
}

export async function count(): Promise<number> {
  const db = await getDb()
  return db.count('commands')
}

export async function addRejection(rejection: Rejection): Promise<void> {
  const db = await getDb()
  await db.put('rejections', rejection)
}

export async function removeRejection(id: string): Promise<void> {
  const db = await getDb()
  await db.delete('rejections', id)
}

export async function getRejections(): Promise<Rejection[]> {
  const db = await getDb()
  const all = await db.getAll('rejections')
  return all.sort((a, b) => a.rejectedAt - b.rejectedAt)
}

// Everything this user's queue holds, rejections included (SYNC-G-106). One
// that can't be cleared is replaced by a new one, which is safe to open: the
// caller forgets everything the page knew of the old one.
export async function clearAll(): Promise<void> {
  try {
    await clearStores()
  } catch (error) {
    console.warn("Replacing the queue, as it can't be cleared:", error)
    await deleteDatabase(STORAGE_NAMES.commandDb)
    dbPromise = null
    noteQueueReplaced()
  }
}

async function clearStores(): Promise<void> {
  const db = await getDb()
  const tx = db.transaction(['commands', 'meta', 'rejections'], 'readwrite')
  await tx.objectStore('commands').clear()
  await tx.objectStore('meta').clear()
  await tx.objectStore('rejections').clear()
  await tx.done
}
