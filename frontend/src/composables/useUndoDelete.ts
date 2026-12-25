import { destroyRef } from '@/stores/optimisticChanges'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import type { ObjectType } from '@/types/pool'

// How long Undo is offered, while nobody is pointing at or focused on it
const UNDO_WINDOW_MS = 10_000
// How long the delete waits at most, however long Undo stays paused; it
// goes as soon as the toast does
const HOLD_LIMIT_MS = 60_000

/**
 * Provides an undo-based deletion flow: queues the DELETE at once but held
 * back until the toast offering Undo goes. The queue hides the object, so a
 * reload within the window keeps the delete the user already sees
 * (SYNC-G-101), and shows it again when Undo takes the command back.
 */
export function useUndoDelete() {
  async function undoableDelete(options: {
    objectType: ObjectType
    objectId: string
    message: string
    apiPath: string
    // Once Undo has put it back: to take the user back to it
    onUndone?: () => void
  }): Promise<void> {
    const notifications = useNotificationsStore()
    const commandQueue = useCommandQueueStore()

    const deletion = destroyRef(options.objectType, options.objectId)
    if (deletion.removed.length === 0) return

    let commandId: string
    try {
      commandId = await commandQueue.hold(
        'DELETE',
        options.apiPath,
        HOLD_LIMIT_MS,
        undefined,
        deletion
      )
    } catch {
      notifications.showError(
        "Couldn't delete: this device couldn't save the change."
      )
      return
    }

    let undone = false

    async function undo(): Promise<void> {
      undone = true
      let cancelled: boolean
      try {
        cancelled = await commandQueue.cancelHeld(commandId)
      } catch (error) {
        console.error('Could not take a delete back:', error)
        notifications.showError(
          "Couldn't undo: this device couldn't save the change."
        )
        return
      }
      if (cancelled) {
        options.onUndone?.()
      } else {
        notifications.showError("Couldn't undo: the delete was already sent.")
      }
    }

    // It then goes at the end of its time, or after a restart
    async function release(): Promise<void> {
      try {
        await commandQueue.releaseHeld(commandId)
      } catch (error) {
        console.error('Could not send a delete early:', error)
      }
    }

    notifications.showInfo(options.message, {
      actionLabel: 'Undo',
      action: () => void undo(),
      duration: UNDO_WINDOW_MS,
      onDismiss: () => {
        if (!undone) {
          void release()
        }
      },
    })
  }

  return { undoableDelete }
}
