<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useNotificationsStore } from '@/stores'
import { storageClosed } from '@/api/storageClosed'
import StorageClosedNotice from './StorageClosedNotice.vue'
import ToastNotification from './ToastNotification.vue'

const notificationsStore = useNotificationsStore()
const { notifications } = storeToRefs(notificationsStore)

// Ctrl or ⌘ and Z takes the latest Undo on offer, so it needs no reaching
// for. A text field keeps the keys for undoing its own typing.
function undoFromKeyboard(event: KeyboardEvent): void {
  const undoKeys =
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'z'
  const offered = [...notifications.value]
    .reverse()
    .find((notification) => notification.actionLabel === 'Undo')
  if (undoKeys && offered?.action && !inTextField(event.target)) {
    event.preventDefault()
    void offered.action()
    notificationsStore.dismiss(offered.id)
  }
}

function inTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  )
}

onMounted(() => window.addEventListener('keydown', undoFromKeyboard))
onBeforeUnmount(() => window.removeEventListener('keydown', undoFromKeyboard))
</script>

<template>
  <!-- Regular toasts (error, info). Each ToastNotification carries its own
       role — alert for error (implicit assertive), status for info (implicit
       polite) — so the container is a plain wrapper, not a live region.
       On a phone they sit low, in reach of a thumb and clear of the header,
       above the pending-changes pill. -->
  <div
    class="pointer-events-none fixed inset-0 z-50 flex flex-col items-end justify-end px-4 pt-6 pb-32 sm:justify-start sm:p-6"
  >
    <StorageClosedNotice v-if="storageClosed" class="mb-4" />
    <TransitionGroup
      tag="div"
      enter-active-class="transform ease-out duration-300 transition"
      enter-from-class="translate-y-2 opacity-0 sm:translate-y-0 sm:translate-x-2"
      enter-to-class="translate-y-0 opacity-100 sm:translate-x-0"
      leave-active-class="transition ease-in duration-100"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
      class="flex w-full flex-col items-end space-y-4"
    >
      <ToastNotification
        v-for="notification in notifications"
        :key="notification.id"
        :notification="notification"
        @dismiss="notificationsStore.dismiss"
        @pause="notificationsStore.pause"
        @resume="notificationsStore.resume"
      />
    </TransitionGroup>
  </div>
</template>
