import { ref } from 'vue'
import { STORAGE_NAMES } from '@/api/storageNames'

// Whether this page lost a database it had open, or couldn't open one. It
// stays that way until a reload, and then a pool cache that still can't be
// opened is replaced (poolDb.ts). Until then nothing is opened again:
// the browser may have emptied it, and what the page remembers (mutation
// numbers, cursors, what is still unsent) would no longer match. A start
// reads everything afresh (SYNC-G-105).
export const storageClosed = ref(false)

// Whether that includes the command queue. Without only the pool cache, the
// app can go on sending.
export const queueClosed = ref(false)

// Whether loading the page again didn't bring it back. Remembered per tab.
export const queueFailedAgain = ref(false)

export function noteCacheClosed(): void {
  storageClosed.value = true
}

export function noteQueueOpened(): void {
  sessionStorage.removeItem(STORAGE_NAMES.queueFailedKey)
}

export function noteQueueClosed(): void {
  queueFailedAgain.value =
    sessionStorage.getItem(STORAGE_NAMES.queueFailedKey) !== null
  sessionStorage.setItem(STORAGE_NAMES.queueFailedKey, 'true')
  queueClosed.value = true
  storageClosed.value = true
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
