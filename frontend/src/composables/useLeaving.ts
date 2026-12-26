import { onUnmounted, watch } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'

/**
 * Tells whether someone went to another page or workspace since a moment.
 * After a save that took a while, only touch what they're doing, or move
 * them on to another page, when they haven't:
 *
 *   const watchForLeaving = useLeaving()
 *
 *   const hasLeft = watchForLeaving()
 *   await save()
 *   if (!hasLeft()) …
 */
export function useLeaving(): () => () => boolean {
  const workspaceStore = useWorkspaceStore()
  let timesLeft = 0
  const leave = () => {
    timesLeft++
  }
  onUnmounted(leave)
  watch(
    () => workspaceStore.currentWorkspaceId,
    (_now, before) => {
      // The first one is chosen for you at start-up
      if (before !== null) {
        leave()
      }
    },
    { flush: 'sync' }
  )

  return () => {
    const timesLeftBefore = timesLeft
    return () => timesLeft !== timesLeftBefore
  }
}
