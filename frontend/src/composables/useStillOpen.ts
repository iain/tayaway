import { onUnmounted } from 'vue'

/**
 * Tells whether the component is still shown. After a save that took a while,
 * only move its user on to another page when they haven't left themselves.
 */
export function useStillOpen(): () => boolean {
  let open = true
  onUnmounted(() => {
    open = false
  })
  return () => open
}
