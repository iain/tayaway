import { watch } from 'vue'

// Runs once an event page has its event, and again for another event. A
// link can lead to an event in another workspace: anything fetched before
// that has opened would be filed under the workspace being left.
export function useWhenEventArrives(
  event: () => { id: string } | undefined,
  run: () => Promise<void>
): void {
  watch(
    () => event()?.id,
    (id) => {
      if (id !== undefined) void run()
    },
    { immediate: true }
  )
}
