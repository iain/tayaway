import { watch } from 'vue'
import { useWebSocketStore } from '@/stores/websocket'

export interface AttemptWait {
  // Whether it ended early, as the connection seems to be back
  wait: (ms: number) => Promise<boolean>
  stop: () => void
}

/** For retrying a request until the server can be reached. */
export function waitBetweenAttempts(): AttemptWait {
  // Kept for the next wait when it happens during an attempt, which can
  // still fail because of the connection from before
  let cameBack = false
  let endWait = (): void => {}

  function onBack(): void {
    cameBack = true
    endWait()
  }

  async function wait(ms: number): Promise<boolean> {
    if (!cameBack) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        endWait = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
    const endedEarly = cameBack
    cameBack = false
    return endedEarly
  }

  window.addEventListener('online', onBack)
  // The browser doesn't notice when it was the server that was away
  const stopWatching = watch(
    () => useWebSocketStore().state,
    (state) => {
      if (state === 'authenticated') {
        onBack()
      }
    },
    { flush: 'sync' }
  )

  function stop(): void {
    window.removeEventListener('online', onBack)
    stopWatching()
  }

  return { wait, stop }
}
