import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { Notification } from '@/types/notification'

export const useNotificationsStore = defineStore('notifications', () => {
  const notifications = ref<Notification[]>([])

  function showError(message: string): void {
    const id = crypto.randomUUID()
    const notification: Notification = {
      id,
      type: 'error',
      message,
    }
    notifications.value.push(notification)

    setTimeout(() => {
      dismiss(id)
    }, 5000)
  }

  function showInfo(
    message: string,
    options?: {
      action?: () => void
      actionLabel?: string
      duration?: number
      // Once it's gone: its time ran out, or it was closed or acted on
      onDismiss?: () => void
    }
  ): string {
    const id = crypto.randomUUID()
    const notification: Notification = {
      id,
      type: 'info',
      message,
      action: options?.action,
      actionLabel: options?.actionLabel,
    }
    notifications.value.push(notification)
    if (options?.onDismiss) {
      onDismissed.set(id, options.onDismiss)
    }
    startTimer(id, options?.duration ?? 4000)

    return id
  }

  // A toast's time left; it doesn't run out while someone is reading it or
  // reaching for its button
  const timers = new Map<
    string,
    { handle?: ReturnType<typeof setTimeout>; endsAt: number; left: number }
  >()
  const onDismissed = new Map<string, () => void>()

  function startTimer(id: string, ms: number): void {
    const handle = setTimeout(() => dismiss(id), ms)
    timers.set(id, { handle, endsAt: Date.now() + ms, left: ms })
  }

  function pause(id: string): void {
    const timer = timers.get(id)
    if (timer?.handle !== undefined) {
      clearTimeout(timer.handle)
      timers.set(id, {
        endsAt: timer.endsAt,
        left: Math.max(0, timer.endsAt - Date.now()),
      })
    }
  }

  function resume(id: string): void {
    const timer = timers.get(id)
    if (timer && timer.handle === undefined) {
      startTimer(id, timer.left)
    }
  }

  function dismiss(id: string): void {
    const index = notifications.value.findIndex((n) => n.id === id)
    if (index !== -1) {
      notifications.value.splice(index, 1)
    }
    clearTimeout(timers.get(id)?.handle)
    timers.delete(id)
    const onDismiss = onDismissed.get(id)
    onDismissed.delete(id)
    onDismiss?.()
  }

  function $reset() {
    notifications.value = []
  }

  return {
    notifications,
    showError,
    showInfo,
    dismiss,
    pause,
    resume,
    $reset,
  }
})
