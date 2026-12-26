import { BEING_CLEARED, STORAGE_NAMES } from '@/api/storageNames'
import { claimStorage, storageOwner } from '@/api/storageOwner'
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
    await oneTabAtATime(async () => {
      if (storageOwner() === userId) {
        // Another tab was first, and may have stored things for the new user
        await teardownSession({ keepStorage: true })
      } else {
        await clearPreviousAccount()
        claimStorage(userId)
      }
    })
  }
}

// Signing out can stop halfway, when the storage closes or the page does
export async function finishClearing(): Promise<void> {
  await oneTabAtATime(async () => {
    // Another tab may have finished it, and someone may have signed in there
    if (storageOwner() === BEING_CLEARED) {
      await teardownSession()
    }
  })
}

async function oneTabAtATime(work: () => Promise<void>): Promise<void> {
  // Every browser the build targets has Web Locks; see tabCoordinator.ts
  if (navigator.locks) {
    await navigator.locks.request(STORAGE_NAMES.accountLockName, work)
  } else {
    await work()
  }
}

async function clearPreviousAccount(): Promise<void> {
  const report = await discardReport()
  await teardownSession()
  if (report) {
    const { useNotificationsStore } = await import('@/stores/notifications')
    useNotificationsStore().showError(report)
  }
}

// The previous account's owner isn't here to confirm, so the next best is
// to say it happened (SYNC-G-103, SYNC-G-601)
async function discardReport(): Promise<string> {
  const queue = useCommandQueueStore()
  try {
    const unsent = await queue.storedCount()
    const unseen = await queue.storedRejectionCount()
    return sentencesFor(unsent, unseen).join(' ')
  } catch (error) {
    console.warn('Could not count what is discarded:', error)
    return "This device couldn't read the saved changes of the account previously signed in here. Any that weren't sent yet are lost."
  }
}

function sentencesFor(unsent: number, unseen: number): string[] {
  const sentences: string[] = []
  if (unsent > 0) {
    sentences.push(
      `${countOf(unsent, 'unsent change')} from the account previously signed in on this device ${pastTenseOfBe(unsent)} discarded.`
    )
  }
  if (unseen > 0) {
    sentences.push(
      `${countOf(unseen, 'change')} that couldn't be saved for the account previously signed in on this device ${pastTenseOfBe(unseen)} discarded unseen.`
    )
  }
  return sentences
}

function countOf(count: number, noun: string): string {
  if (count === 1) {
    return `1 ${noun}`
  } else {
    return `${count} ${noun}s`
  }
}

function pastTenseOfBe(count: number): string {
  if (count === 1) {
    return 'was'
  } else {
    return 'were'
  }
}
