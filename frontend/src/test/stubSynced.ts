import { ref, type Ref } from 'vue'
import { useWebSocketStore } from '@/stores/websocket'

// Stands in for the store's own `hasSynced`, which only messages of the server
// change. Before anything reads it through storeToRefs.
export function stubSynced(value: boolean): Ref<boolean> {
  const hasSynced = ref(value)
  Object.assign(useWebSocketStore(), { hasSynced })
  return hasSynced
}
