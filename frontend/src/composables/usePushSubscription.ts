import { ref } from 'vue'
import type { ApiError } from '@/api/client'
import {
  checkPush,
  pushOn,
  testPush,
  turnPushOff,
  turnPushOn,
} from '@/api/pushSubscription'
import { supportsPush } from '@/api/browserPush'

/**
 * Push subscription helper. Browsers gate `pushManager.subscribe` on a
 * granted Notification permission, so the typical flow is: prompt →
 * subscribe → POST credentials to the backend. The composable surfaces
 * the round-trip as one `subscribe()` call plus reactive state for
 * UIs to render permission banners. `subscribed` is null until `check()`,
 * or a change, has told whether push is on.
 */
export function usePushSubscription() {
  const supported = ref(supportsPush())
  const permission = ref<NotificationPermission | 'unsupported'>(
    supportsPush() ? Notification.permission : 'unsupported'
  )
  const subscribing = ref(false)
  const error = ref<string | null>(null)

  async function subscribe(): Promise<boolean> {
    if (!supported.value) {
      error.value = 'Push notifications aren’t supported in this browser.'
      return false
    }

    subscribing.value = true
    error.value = null
    try {
      const result = await Notification.requestPermission()
      permission.value = result
      if (result !== 'granted') {
        error.value =
          result === 'denied'
            ? 'You blocked notifications. Re-enable them in your browser settings.'
            : 'Notifications permission was dismissed.'
        return false
      }

      await turnPushOn()
      return true
    } catch (e) {
      // The browser throws an Error, the API client an ApiError
      const { message } = e as Error | ApiError
      error.value = message || 'Could not enable push notifications.'
      return false
    } finally {
      subscribing.value = false
    }
  }

  async function sendTest(): Promise<boolean> {
    error.value = null
    try {
      await testPush()
      return true
    } catch (e) {
      const { message } = e as Error | ApiError
      error.value = message || "Couldn't send a test push."
      return false
    }
  }

  return {
    supported,
    permission,
    subscribing,
    error,
    subscribed: pushOn,
    check: checkPush,
    subscribe,
    unsubscribe: turnPushOff,
    sendTest,
  }
}
