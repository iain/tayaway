import { ref } from 'vue'

// Whether this page lost a database it needs, or couldn't open it. It stays
// that way until a reload.
// It isn't opened again: the browser may have emptied it, and what the page
// remembers (mutation numbers, cursors, what is still unsent) would no
// longer match. A start reads everything afresh (SYNC-G-105).
export const storageClosed = ref(false)

export function noteStorageClosed(): void {
  storageClosed.value = true
}

// For openDB, when its database closes under this page
export const whenClosed = {
  // By the browser, such as when storage runs low
  terminated: noteStorageClosed,
  // By us, as a newer version of the app in another tab waits to upgrade it
  blocking(_from: number, _to: number | null, event: IDBVersionChangeEvent) {
    const database = event.target as IDBDatabase
    database.close()
    noteStorageClosed()
  },
}
