import { ref } from 'vue'
import { STORAGE_NAMES } from '@/api/storageNames'

// Whether this page lost a database it had open, or couldn't open one. It
// stays that way until a reload, and then a pool cache that still can't be
// opened is replaced (poolDb.ts). Until then nothing is opened again:
// the browser may have emptied it, and what the page remembers (mutation
// numbers, cursors, what is still unsent) would no longer match. A start
// reads everything afresh (SYNC-G-105). Signing out forgets all that too, so
// it can replace a closed queue.
export const storageClosed = ref(false)
let cacheClosed = false

// Whether that includes the command queue. Without only the pool cache, the
// app can go on sending.
export const queueClosed = ref(false)

// Whether loading the page again didn't bring it back. Remembered per tab.
export const queueFailedAgain = ref(false)

// Whether QueueClosedDialog shows, which the user can close
export const askingToReload = ref(false)

export function noteCacheClosed(): void {
  cacheClosed = true
  storageClosed.value = true
}

export function noteQueueOpened(): void {
  withSessionStorage((storage) =>
    storage.removeItem(STORAGE_NAMES.queueFailedKey)
  )
}

export function noteQueueClosed(): void {
  // Closing while it is first read is noticed twice
  if (queueClosed.value) return
  queueClosed.value = true
  storageClosed.value = true
  askingToReload.value = true
  withSessionStorage((storage) => {
    queueFailedAgain.value =
      storage.getItem(STORAGE_NAMES.queueFailedKey) !== null
    storage.setItem(STORAGE_NAMES.queueFailedKey, 'true')
  })
}

export function noteQueueReplaced(): void {
  queueClosed.value = false
  storageClosed.value = cacheClosed
  queueFailedAgain.value = false
  askingToReload.value = false
  noteQueueOpened()
}

// Whatever closed the queue can also be wrong with this
function withSessionStorage(use: (storage: Storage) => void): void {
  try {
    use(sessionStorage)
  } catch (error) {
    console.warn('Could not use sessionStorage:', error)
  }
}

// For openDB: notes when its database closes under this page
export function whenClosed(note: () => void) {
  return {
    // By the browser, such as when storage runs low
    terminated: note,
    // By us, as a newer version of the app in another tab waits to upgrade it
    blocking(_from: number, _to: number | null, event: IDBVersionChangeEvent) {
      const database = event.target as IDBDatabase
      database.close()
      note()
    },
  }
}
