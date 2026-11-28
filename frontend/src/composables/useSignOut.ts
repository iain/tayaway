import { useRouter } from 'vue-router'
import { useAuthStore, UnsentChangesError } from '@/stores/auth'

function unsentChangesQuestion(count: number): string {
  let changes = `${count} changes haven't`
  if (count === 1) {
    changes = "1 change hasn't"
  }
  return `${changes} been sent yet. If you sign out now, they will be lost. Sign out anyway?`
}

// Signing out deletes this device's unsent changes, so the user decides
// what happens to any the queue couldn't send first (SYNC-G-106).
export function useSignOut() {
  const router = useRouter()
  const authStore = useAuthStore()

  async function signOut(): Promise<void> {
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
