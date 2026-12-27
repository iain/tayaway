import { ref } from 'vue'
import { rawApi } from '@/api/client'
import { EarlierSessionError, watchForSessionChange } from '@/api/signIns'
import { STORAGE_NAMES } from '@/api/storageNames'
import { useAuthStore } from '@/stores/auth'

interface PushConfig {
  vapidPublicKey: string
  // Whether the server has this browser's subscription, for this user. An older
  // server doesn't say.
  registered?: boolean
}

// Push that a user wants here, from before the browser's subscription is
// changed until the server has the new one
interface Unregistered {
  userId: string
  // The endpoints this browser had before, for the server to forget
  replaces: string[]
}

export function supportsPush(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

// Whether push reaches the current user here; null until that's known
export const pushOn = ref<boolean | null>(null)

/**
 * Finds out whether push is on, and repairs it where that's possible without
 * asking. A subscription only works with the VAPID key it was made with, so
 * once the server has another key, it's replaced. What fails is tried again
 * at the next check.
 *
 * A subscription stays in the browser when its user signs out. Whoever signs
 * in next never asked for push, so the server says whose it is first, and
 * another user's goes.
 */
export async function checkPush(): Promise<void> {
  const userChangedSince = watchForUserChange()
  let on = false
  if (supportsPush()) {
    try {
      on = await oneAtATime(() => findOutAndRepair(userChangedSince))
    } catch (error) {
      console.warn('Could not renew the push subscription:', error)
    }
  }
  if (!userChangedSince()) {
    pushOn.value = on
  }
}

async function findOutAndRepair(
  userChangedSince: () => boolean
): Promise<boolean> {
  const subscription = await currentSubscription()
  const unregistered = unregisteredHere()
  if (!subscription && !unregistered) {
    return false
  }
  let config: PushConfig | null
  try {
    config = await pushConfig(subscription?.endpoint)
  } catch {
    // Offline, say
    config = null
  }

  if (userChangedSince()) {
    return false
  }
  if (config?.registered === undefined) {
    // What this browser knows has to do
    return subscription !== null && !unregistered
  }
  const wanted = config.registered || unregistered !== null
  const current =
    subscription !== null && !isForAnotherKey(subscription, config)
  if (config.registered && current) {
    setUnregistered(null)
    return true
  } else if (wanted && Notification.permission === 'granted') {
    await register(config, current, userChangedSince)
    return true
  } else {
    if (!wanted) {
      await subscription?.unsubscribe()
    }
    return false
  }
}

export async function turnPushOn(): Promise<void> {
  const userChangedSince = watchForUserChange()
  // Before taking the turn of the other tabs, as it may never come
  await navigator.serviceWorker.ready
  await oneAtATime(async () => {
    await register(await pushConfig(), false, userChangedSince)
    pushOn.value = true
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
    setUnregistered(null)
    pushOn.value = false
  })
}

// Has the server send a push to this device. When that fails, the server may
// have found out that the subscription doesn't work any more.
export async function testPush(): Promise<void> {
  const subscription = await currentSubscription()
  try {
    await rawApi.post(
      '/notifications/push-subscriptions/test',
      { endpoint: subscription?.endpoint ?? '' },
      { silent: true }
    )
  } catch (error) {
    await checkPush()
    throw error
  }
}

// Subscribes with the server's key, unless what the browser has can stay, and
// tells the server
async function register(
  config: PushConfig,
  keep: boolean,
  userChangedSince: () => boolean
): Promise<void> {
  let subscription = await currentSubscription()
  const replaces = new Set(unregisteredHere()?.replaces)
  if (subscription) {
    replaces.add(subscription.endpoint)
  }
  stopIf(userChangedSince())
  setUnregistered({
    userId: useAuthStore().currentUserId!,
    replaces: [...replaces],
  })
  if (subscription && !keep) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await subscribeWith(config.vapidPublicKey)
  stopIf(userChangedSince())
  await rawApi.post(
    '/notifications/push-subscriptions',
    { ...credentials(subscription), replaces: [...replaces] },
    { silent: true }
  )
  setUnregistered(null)
}

function watchForUserChange(): () => boolean {
  const authStore = useAuthStore()
  const userId = authStore.currentUserId
  const sessionChangedSince = watchForSessionChange()
  return () => sessionChangedSince() || authStore.currentUserId !== userId
}

// The request would sign up whoever is signed in by now
function stopIf(userChanged: boolean): void {
  if (userChanged) {
    throw new EarlierSessionError()
  }
}

// Tabs share the subscription, so only one changes it at a time
async function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  // Every browser the build targets has Web Locks; see tabCoordinator.ts
  if (navigator.locks) {
    return navigator.locks.request(
      STORAGE_NAMES.pushLockName,
      work
    ) as Promise<T>
  } else {
    return work()
  }
}

async function currentSubscription(): Promise<PushSubscription | null> {
  // Without waiting for `ready`: it never comes when the service worker
  // can't be installed
  const registration = await navigator.serviceWorker.getRegistration()
  return (await registration?.pushManager.getSubscription()) ?? null
}

async function subscribeWith(publicKey: string): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToBuffer(publicKey),
  })
}

async function pushConfig(endpoint = ''): Promise<PushConfig> {
  const { data } = await rawApi.get<PushConfig>(
    `/notifications/push-config?endpoint=${encodeURIComponent(endpoint)}`,
    { silent: true }
  )
  if (!data.vapidPublicKey) {
    throw new Error('Push notifications are not configured on the server.')
  }
  return data
}

function isForAnotherKey(
  subscription: PushSubscription,
  config: PushConfig
): boolean {
  const key = subscription.options.applicationServerKey
  if (key) {
    const current = arrayBufferToBase64(
      urlBase64ToBuffer(config.vapidPublicKey)
    )
    return arrayBufferToBase64(key) !== current
  } else {
    // Not every browser has to tell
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

// Another user's is theirs to finish
function unregisteredHere(): Unregistered | null {
  const stored = localStorage.getItem(STORAGE_NAMES.pushUnregisteredKey)
  const unregistered = stored && (JSON.parse(stored) as Unregistered)
  if (unregistered && unregistered.userId === useAuthStore().currentUserId) {
    return unregistered
  } else {
    return null
  }
}

function setUnregistered(unregistered: Unregistered | null): void {
  if (unregistered) {
    localStorage.setItem(
      STORAGE_NAMES.pushUnregisteredKey,
      JSON.stringify(unregistered)
    )
  } else {
    localStorage.removeItem(STORAGE_NAMES.pushUnregisteredKey)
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
