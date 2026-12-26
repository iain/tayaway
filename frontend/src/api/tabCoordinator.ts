// Coordinates the tabs of one browser profile around the shared command
// queue (OQ-7, SYNC-G-901). One tab, elected with a Web Lock, sends every
// command: mutation numbers come from one shared counter, and two tabs
// sending at once could let a higher number overtake a lower one, which the
// server would then drop as a duplicate. The others queue and tell the
// sender over a BroadcastChannel, and hear back what happened.
//
// Where Web Locks are missing every tab sends (the lock-free fallback);
// that is only safe with one tab open.

import { watch } from 'vue'
import type { OptimisticRef } from '@/api/commandDb'
import { queueClosed } from '@/api/storageClosed'
import { STORAGE_NAMES } from '@/api/storageNames'
import type { AcceptedProfile } from '@/stores/profileChanges'

export type TabMessage =
  | { type: 'enqueued' }
  | { type: 'changed' }
  | { type: 'accepted'; change: AcceptedProfile }
  | {
      type: 'outcome'
      outcome: 'confirmed' | 'rejected'
      // Of a confirmed change: only the tab that sent it knows
      mutationId?: number
      optimistic: OptimisticRef | OptimisticRef[] | undefined
    }

export interface TabCoordinator {
  isSender(): boolean
  post(message: TabMessage): void
  onMessage(listener: (message: TabMessage) => void): void
  onBecomeSender(listener: () => void): void
}

const LOCK_NAME = STORAGE_NAMES.lockName
const CHANNEL_NAME = STORAGE_NAMES.channelName

export function createTabCoordinator(): TabCoordinator {
  let sender = false
  const becomeSenderListeners: (() => void)[] = []
  const messageListeners: ((message: TabMessage) => void)[] = []
  const channel =
    typeof BroadcastChannel === 'function'
      ? new BroadcastChannel(CHANNEL_NAME)
      : null

  if (channel) {
    channel.onmessage = (event: MessageEvent<TabMessage>) => {
      for (const listener of messageListeners) listener(event.data)
    }
  }

  let locks: LockManager | undefined
  if (typeof navigator !== 'undefined') {
    locks = navigator.locks
  }
  if (locks) {
    // Held until this tab closes, or can't read the queue any more; then
    // the next tab in line gets it
    const waitForTurn = () =>
      void locks.request(LOCK_NAME, async () => {
        if (!queueClosed.value) {
          sender = true
          for (const listener of becomeSenderListeners) listener()
          await untilQueueCloses()
          sender = false
        }
      })
    waitForTurn()
    // Signing out replaces a closed queue
    watch(
      queueClosed,
      (closed) => {
        if (!closed) waitForTurn()
      },
      { flush: 'sync' }
    )
  } else {
    // Every browser the build targets has Web Locks (Chrome 69, Firefox 96,
    // Safari 15.4); without them, as in an older browser, each tab sends,
    // which is only safe with one tab open
    sender = true
  }

  return {
    isSender: () => sender,
    post: (message) => channel?.postMessage(message),
    onMessage: (listener) => messageListeners.push(listener),
    onBecomeSender: (listener) => becomeSenderListeners.push(listener),
  }
}

function untilQueueCloses(): Promise<void> {
  return new Promise((resolve) => {
    watch(queueClosed, () => resolve(), { once: true, flush: 'sync' })
  })
}

// One per tab
let instance: TabCoordinator | null = null

export function tabCoordinator(): TabCoordinator {
  instance ??= createTabCoordinator()
  return instance
}

export function setTabCoordinatorForTests(
  coordinator: TabCoordinator | null
): void {
  instance = coordinator
}
