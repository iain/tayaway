import type { StoredCommand } from '@/api/commandDb'
import { reportSyncEvent } from '@/api/syncReporter'
import { optimisticRefs, showChange } from './optimisticChanges'

// Shows what a command in the queue did. A courtesy: the command is sent
// either way, and a start that stopped here would leave the app offline.
export function showChangesOf({
  optimistic,
  mutationId,
}: Pick<StoredCommand, 'optimistic' | 'mutationId'>): void {
  for (const ref of optimisticRefs(optimistic)) {
    try {
      showChange(ref, mutationId)
    } catch (error) {
      console.error('Could not show a queued change:', error)
      reportSyncEvent('unhandled', { messageType: 'queued_command' })
    }
  }
}
