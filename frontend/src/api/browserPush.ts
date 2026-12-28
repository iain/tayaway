import { storageIsKept } from '@/api/storageOwner'
import { withinLimit } from '@/utils/withinLimit'

const READ_LIMIT_MS = 1_000
const STOP_LIMIT_MS = 2_000

export function supportsPush(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  // Without waiting for `ready`: it never comes when the service worker
  // can't be installed
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

// For the sign-out request, which a browser that doesn't answer must not hold up
export async function endpointToForget(): Promise<string | undefined> {
  const subscription = await withinLimit(
    currentSubscription().catch(() => null),
    READ_LIMIT_MS,
    null
  )
  return subscription?.endpoint
}

// Once a user is done with this browser: notifications name people and tasks,
// and someone else may use it next. Doesn't rely on the server, which may not
// have heard which endpoint to forget.
export async function stopPushHere(): Promise<void> {
  if (supportsPush()) {
    await withinLimit(stopAndTakeAway(), STOP_LIMIT_MS, undefined)
  }
}

// In this order, as another notification can arrive until push has stopped
async function stopAndTakeAway(): Promise<void> {
  await warnWhenItFails(async () => {
    const subscription = await currentSubscription()
    if (!someoneSignedIn()) {
      await subscription?.unsubscribe()
    }
  })
  await warnWhenItFails(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    const shown = (await registration?.getNotifications()) ?? []
    if (!someoneSignedIn()) {
      shown.forEach((notification) => notification.close())
    }
  })
}

// Only when this took longer than the limit. Then checkPush sorts out whose
// the push is.
function someoneSignedIn(): boolean {
  return storageIsKept()
}

async function warnWhenItFails(work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch (error) {
    console.warn('Could not stop push in this browser:', error)
  }
}
