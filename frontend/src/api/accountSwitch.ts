import { teardownSession } from '@/api/teardownSession'
import { useCommandQueueStore } from '@/stores/commandQueue'

// Signing in as a different user than the one whose client state is live
// (or still persisted from an earlier session) must not inherit that state:
// pool objects carry per-user permission stamps, and the strictly-newer
// updatedAt merge never refreshes a permission-only difference, so the stale
// stamps would stick forever. The old user's queued offline mutations must
// not replay under the new session either (SYNC-G-106). Everything is torn
// down before the new identity is adopted.
export async function leavePreviousAccount(
  previousUserId: string | null,
  userId: string
): Promise<void> {
  if (previousUserId !== null && previousUserId !== userId) {
    const discarded = await useCommandQueueStore().storedCount()
    await teardownSession()
    if (discarded > 0) {
      await reportDiscardedChanges(discarded)
    }
  }
}

// The previous account's owner isn't here to confirm, so the next best is
// to say it happened (SYNC-G-103)
async function reportDiscardedChanges(count: number): Promise<void> {
  const { useNotificationsStore } = await import('@/stores/notifications')
  let message: string
  if (count === 1) {
    message = '1 unsent change'
  } else {
    message = `${count} unsent changes`
  }
  useNotificationsStore().showError(
    `${message} from the account previously signed in on this device ${pastTenseOfBe(count)} discarded.`
  )
}

function pastTenseOfBe(count: number): string {
  if (count === 1) {
    return 'was'
  } else {
    return 'were'
  }
}
