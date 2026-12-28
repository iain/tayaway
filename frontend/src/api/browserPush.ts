import { withinLimit } from '@/utils/withinLimit'

const READ_LIMIT_MS = 1_000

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

// For signing out, which a browser that can't tell must not hold up
export async function subscriptionToEnd(): Promise<PushSubscription | null> {
  if (supportsPush()) {
    return withinLimit(
      currentSubscription().catch(() => null),
      READ_LIMIT_MS,
      null
    )
  } else {
    return null
  }
}
