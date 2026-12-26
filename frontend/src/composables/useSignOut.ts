import { useRouter } from 'vue-router'
import { askingToReload, queueClosed } from '@/api/storageClosed'
import {
  SignOutFailedError,
  StorageClosedError,
  useAuthStore,
  UnsentChangesError,
} from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'

const STILL_SIGNED_IN =
  "Couldn't reach the server, so you're still signed in and nothing was deleted. Connect to the internet and try again."

const RELOAD_FIRST =
  "You're still signed in, as your data couldn't be deleted from this device. Reload the app and sign out again."

function unsentChangesQuestion(count: number): string {
  let changes = `${count} changes haven't`
  if (count === 1) {
    changes = "1 change hasn't"
  }
  return `${changes} been saved yet. If you sign out now, they will be lost. Sign out anyway?`
}

// Signing out deletes this device's unsent changes, so the user decides
// what happens to any the queue couldn't send first (SYNC-G-106).
export function useSignOut() {
  const router = useRouter()
  const authStore = useAuthStore()

  async function signOut(): Promise<void> {
    try {
      await signOutAsking()
    } catch (e) {
      if (e instanceof SignOutFailedError) {
        useNotificationsStore().showError(STILL_SIGNED_IN)
      } else if (e instanceof StorageClosedError) {
        if (queueClosed.value) {
          // Says what can be done about it
          askingToReload.value = true
        } else {
          useNotificationsStore().showError(RELOAD_FIRST)
        }
      } else {
        throw e
      }
    }
  }

  async function signOutAsking(): Promise<void> {
    let signedOut = true
    try {
      await authStore.logout()
    } catch (e) {
      if (e instanceof UnsentChangesError) {
        signedOut = window.confirm(unsentChangesQuestion(e.count))
      } else {
        throw e
      }
      if (signedOut) {
        await authStore.logout({ discardUnsent: true })
      }
    }
    if (signedOut) {
      await router.push('/login')
    }
  }

  return { signOut }
}
