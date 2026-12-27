import { rawApi } from '@/api/client'
import { wasRefused } from '@/api/networkError'

interface PushConfigResponse {
  vapidPublicKey: string
}

// The endpoint the server still has, from when the app starts replacing its
// subscription until the server has the new one
const REPLACING_KEY = 'tayaway:push:replacing'
const LOCK_NAME = 'tayaway-push-subscription'

export function supportsPush(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

// Off while a new subscription isn't known to the server: nothing arrives
export async function isPushOn(): Promise<boolean> {
  if (supportsPush()) {
    return oneAtATime(async () => {
      const subscription = await currentSubscription()
      return subscription !== null && replacing() === null
    })
  } else {
    return false
  }
}

export async function turnPushOn(): Promise<void> {
  await oneAtATime(async () => {
    const publicKey = await vapidPublicKey()
    const existing = await currentSubscription()
    if (existing) {
      await existing.unsubscribe()
    }
    const subscription = await subscribeWith(publicKey)
    await rawApi.post(
      '/notifications/push-subscriptions',
      credentials(subscription),
      { silent: true }
    )
    setReplacing(null)
  })
}

export async function turnPushOff(): Promise<void> {
  await oneAtATime(async () => {
    const subscription = await currentSubscription()
    if (subscription) {
      await rawApi.delete(
        `/notifications/push-subscriptions?endpoint=${encodeURIComponent(subscription.endpoint)}`,
        { silent: true }
      )
      await subscription.unsubscribe()
    }
    setReplacing(null)
  })
}

/**
 * A subscription only works with the VAPID key it was made with. Once the
 * server has another key, this replaces it, without asking: the user already
 * gave permission. What fails is tried again at the next start.
 */
export async function renewPushSubscription(): Promise<void> {
  if (!supportsPush() || Notification.permission !== 'granted') return
  try {
    const subscription = await currentSubscription()
    if (subscription || replacing() !== null) {
      const publicKey = await vapidPublicKey()
      if (replacing() !== null || isForAnotherKey(subscription, publicKey)) {
        await oneAtATime(() => replaceSubscription(publicKey))
      }
    }
  } catch (error) {
    console.warn('Could not renew the push subscription:', error)
  }
}

async function replaceSubscription(publicKey: string): Promise<void> {
  let subscription = await currentSubscription()
  if (subscription && isForAnotherKey(subscription, publicKey)) {
    setReplacing(replacing() ?? subscription.endpoint)
    await subscription.unsubscribe()
    subscription = null
  }
  const replaces = replacing()
  // Otherwise another tab was first
  if (replaces !== null) {
    subscription ??= await subscribeWith(publicKey)
    await registerInPlaceOf(replaces, subscription)
    setReplacing(null)
  }
}

async function registerInPlaceOf(
  replaces: string,
  subscription: PushSubscription
): Promise<void> {
  try {
    await rawApi.put(
      '/notifications/push-subscriptions',
      { replaces, ...credentials(subscription) },
      { silent: true }
    )
  } catch (error) {
    // Not this user's: whoever was signed in before turned push on here
    if (wasRefused(error)) {
      await subscription.unsubscribe()
    } else {
      throw error
    }
  }
}

// Tabs share the subscription, so only one changes it at a time
async function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  // Every browser the build targets has Web Locks; see tabCoordinator.ts
  if (navigator.locks) {
    return navigator.locks.request(LOCK_NAME, work) as Promise<T>
  } else {
    return work()
  }
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.getSubscription()
}

async function subscribeWith(publicKey: string): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToBuffer(publicKey),
  })
}

async function vapidPublicKey(): Promise<string> {
  const { data } = await rawApi.get<PushConfigResponse>(
    '/notifications/push-config',
    { silent: true }
  )
  if (!data.vapidPublicKey) {
    throw new Error('Push notifications are not configured on the server.')
  }
  return data.vapidPublicKey
}

function isForAnotherKey(
  subscription: PushSubscription | null,
  publicKey: string
): boolean {
  const key = subscription?.options.applicationServerKey
  if (key) {
    const current = arrayBufferToBase64(urlBase64ToBuffer(publicKey))
    return arrayBufferToBase64(key) !== current
  } else {
    // Nothing to compare
    return false
  }
}

function credentials(subscription: PushSubscription) {
  const p256dhKey = subscription.getKey('p256dh')
  const authKey = subscription.getKey('auth')
  if (!p256dhKey || !authKey) {
    throw new Error('Browser did not return push keys.')
  }
  return {
    endpoint: subscription.endpoint,
    p256dhKey: arrayBufferToBase64(p256dhKey),
    authKey: arrayBufferToBase64(authKey),
  }
}

function replacing(): string | null {
  return localStorage.getItem(REPLACING_KEY)
}

function setReplacing(endpoint: string | null): void {
  if (endpoint === null) {
    localStorage.removeItem(REPLACING_KEY)
  } else {
    localStorage.setItem(REPLACING_KEY, endpoint)
  }
}

function urlBase64ToBuffer(base64String: string): ArrayBuffer {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  const buffer = new ArrayBuffer(rawData.length)
  const view = new Uint8Array(buffer)
  for (let i = 0; i < rawData.length; i += 1) view[i] = rawData.charCodeAt(i)
  return buffer
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}
