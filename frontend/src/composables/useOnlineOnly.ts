import { computed, ref, type ComputedRef } from 'vue'
import { useSyncStatusStore } from '@/stores/syncStatus'

// Actions that need a connection (SYNC-G-706): they go straight to the
// server instead of through the offline queue. Declared in one place so
// the user is told before starting one offline, not with a failure after.
// Those done before signing in have no sync connection to go by, only the
// browser's idea of being online.
const ONLINE_ONLY = {
  signIn: { label: 'Signing in', signedIn: false },
  changeEmail: { label: 'Changing your email address', signedIn: true },
  managePasskeys: { label: 'Managing passkeys', signedIn: true },
  manageSessions: { label: 'Managing sessions', signedIn: true },
  managePushNotifications: {
    label: 'Setting up push notifications',
    signedIn: true,
  },
  notificationSettings: {
    label: 'Changing notification settings',
    signedIn: true,
  },
  acceptInvite: { label: 'Accepting an invite', signedIn: false },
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
  const available = computed(() => {
    if (ONLINE_ONLY[action].signedIn) {
      return useSyncStatusStore().connection !== 'offline'
    } else {
      return browserOnline.value
    }
  })
  const reason = computed(() => {
    if (available.value) {
      return null
    } else {
      return `${ONLINE_ONLY[action].label} needs a connection.`
    }
  })
  return { available, reason }
}
