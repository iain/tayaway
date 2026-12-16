import { computed, ref, type ComputedRef } from 'vue'

// Actions that need a connection (SYNC-G-706): they go straight to the
// server instead of through the offline queue. Declared in one place so
// the user is told before starting one offline, not with a failure after.
// They are plain requests, so they go by the browser's network, not the
// sync connection, which may still be opening or be shown as offline for
// a while after it recovered (SYNC-G-1010).
const ONLINE_ONLY = {
  signIn: 'Signing in',
  changeEmail: 'Changing your email address',
  managePasskeys: 'Managing passkeys',
  manageSessions: 'Managing sessions',
  managePushNotifications: 'Setting up push notifications',
  notificationSettings: 'Changing notification settings',
  acceptInvite: 'Accepting an invite',
} as const

export type OnlineOnlyAction = keyof typeof ONLINE_ONLY

export const ONLINE_ONLY_ACTIONS = Object.keys(
  ONLINE_ONLY
) as OnlineOnlyAction[]

export function isOnlineOnly(action: string): action is OnlineOnlyAction {
  return action in ONLINE_ONLY
}

const browserOnline = ref(navigator.onLine)
window.addEventListener('online', () => {
  browserOnline.value = true
})
window.addEventListener('offline', () => {
  browserOnline.value = false
})

export function useOnlineOnly(action: OnlineOnlyAction): {
  available: ComputedRef<boolean>
  reason: ComputedRef<string | null>
} {
  const available = computed(() => browserOnline.value)
  const reason = computed(() => {
    if (available.value) {
      return null
    } else {
      return `${ONLINE_ONLY[action]} needs a connection.`
    }
  })
  return { available, reason }
}
