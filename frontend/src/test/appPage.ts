// The browser page the app runs in, for tests that start the app more than once
import { vi } from 'vitest'
import type { poolPersistence } from '@/api/poolPersistence'
import type { useCommandQueueStore } from '@/stores/commandQueue'
import type { useWebSocketStore } from '@/stores/websocket'
import { untilQuiet } from './untilQuiet'

type App = {
  persistence: typeof poolPersistence
  socket: ReturnType<typeof useWebSocketStore>
  queue: ReturnType<typeof useCommandQueueStore>
}

// Every timer set since the last page closed, by the app or by a test
const timers = new Set<ReturnType<typeof setTimeout>>()

for (const name of ['setTimeout', 'setInterval'] as const) {
  const schedule = globalThis[name] as unknown as (
    ...args: unknown[]
  ) => ReturnType<typeof setTimeout>
  globalThis[name] = ((...args: unknown[]) => {
    const timer = schedule(...args)
    timers.add(timer)
    return timer
  }) as never
}

function stopTimers(): void {
  timers.forEach((timer) => clearTimeout(timer))
  timers.clear()
}

// Over a channel, the stores of an earlier start would still answer as if they
// were another tab
export function openOnlyTab(): void {
  vi.stubGlobal('BroadcastChannel', undefined)
}

// Leaving the app stores what is buffered
export async function leaveApp(): Promise<void> {
  const visible = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockReturnValue('hidden')
  window.dispatchEvent(new Event('pagehide'))
  visible.mockRestore()
  await untilQuiet()
}

// Nothing of a closed page goes on. Here it would work on the stores of the
// next start, such as the timer that sends a deletion once its Undo is gone.
export async function closePage(app: App): Promise<void> {
  app.persistence.stopPersisting()
  app.socket.disconnect()
  app.queue.$reset()
  stopTimers()
  await untilQuiet()
  // What was still under way can have set new ones
  stopTimers()
}
