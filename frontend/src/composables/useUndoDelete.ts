import { useObjectPoolStore } from '@/stores/objectPool'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import type { ObjectType } from '@/types/pool'

const UNDO_WINDOW_MS = 5000

/**
 * Provides an undo-based deletion flow: optimistically removes the object from
 * the pool, shows a toast with "Undo", and queues the DELETE at once but held
 * back until the undo window closes. Queuing at once means a reload within
 * the window keeps the delete the user already sees (SYNC-G-101); Undo takes
 * the held command back before it is ever sent.
 */
export function useUndoDelete() {
  async function undoableDelete(options: {
    objectType: ObjectType
    objectId: string
    message: string
    apiPath: string
  }): Promise<void> {
    const pool = useObjectPoolStore()
    const notifications = useNotificationsStore()
    const commandQueue = useCommandQueueStore()

    const removedObjects = pool.cascadeRemove(
      options.objectType,
      options.objectId
    )
    if (removedObjects.length === 0) return

    // The rollback linkage rides along so a rejected delete restores the
    // objects instead of stranding the local deletion.
    let commandId: string
    try {
      commandId = await commandQueue.hold(
        'DELETE',
        options.apiPath,
        UNDO_WINDOW_MS,
        undefined,
        { kind: 'destroy', removed: removedObjects }
      )
    } catch {
      pool.restore(removedObjects)
      notifications.showError(
        "Couldn't delete: this device couldn't save the change."
      )
      return
    }

    async function undo(): Promise<void> {
      const cancelled = await commandQueue.cancelHeld(commandId)
      if (cancelled) {
        pool.restore(removedObjects)
      } else {
        notifications.showError("Couldn't undo: the delete was already sent.")
      }
    }

    notifications.showInfo(options.message, {
      actionLabel: 'Undo',
      action: () => void undo(),
      duration: UNDO_WINDOW_MS,
    })
  }

  return { undoableDelete }
}
