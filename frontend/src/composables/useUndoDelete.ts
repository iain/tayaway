import { useObjectPoolStore } from '@/stores/objectPool'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useNotificationsStore } from '@/stores/notifications'
import type { ObjectType } from '@/types/pool'
import { once } from '@/utils/once'

const UNDO_WINDOW_MS = 5000

/**
 * Provides an undo-based deletion flow: queues the DELETE at once but held
 * back until the undo window closes, removes the object from the pool as
 * soon as that command is stored, and shows a toast with "Undo". Storing
 * first means a reload within the window keeps the delete the user already
 * sees (SYNC-G-101); Undo takes the held command back before it is ever
 * sent.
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

    const removedObjects = pool.cascadeOf(options.objectType, options.objectId)
    if (removedObjects.length === 0) return

    const show = once(() =>
      pool.cascadeRemove(options.objectType, options.objectId)
    )
    // The rollback linkage rides along so a rejected delete restores the
    // objects instead of stranding the local deletion.
    let commandId: string
    try {
      commandId = await commandQueue.hold(
        'DELETE',
        options.apiPath,
        UNDO_WINDOW_MS,
        undefined,
        { kind: 'destroy', removed: removedObjects },
        { onStored: show.run }
      )
      show.run()
    } catch {
      // Puts back only what is gone: restore leaves present objects alone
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
