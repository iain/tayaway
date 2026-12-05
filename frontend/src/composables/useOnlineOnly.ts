import { computed, type ComputedRef } from 'vue'
import { useSyncStatusStore } from '@/stores/syncStatus'

// Actions that need a connection (SYNC-G-706): they go straight to the
// server instead of through the offline queue. Declared in one place so
// the user is told before starting one offline, not with a failure after.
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

export function isOnlineOnly(action: string): action is OnlineOnlyAction {
  return action in ONLINE_ONLY
}

export function useOnlineOnly(action: OnlineOnlyAction): {
  available: ComputedRef<boolean>
  reason: ComputedRef<string | null>
} {
  const status = useSyncStatusStore()
  const available = computed(() => status.connection !== 'offline')
  const reason = computed(() =>
    available.value ? null : `${ONLINE_ONLY[action]} needs a connection.`
  )
  return { available, reason }
}
