<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import AlertBox from '@/components/common/AlertBox.vue'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import { deletesSomethingGone } from '@/api/deletesSomethingGone'
import { statusOf } from '@/api/networkError'
import { useNotificationsStore } from '@/stores/notifications'

/**
 * Asks before removing a way into the account, and only calls it removed
 * once the server has. No Undo: a request that waits for one can get lost,
 * and a lost phone would stay signed in.
 */
const props = defineProps<{
  open: boolean
  title: string
  confirmLabel: string
  /** Why it can't be done now, while there's no connection. */
  offlineReason: string | null
  remove: () => Promise<void>
}>()

const emit = defineEmits<{
  close: []
  removed: []
}>()

// It keeps showing what it asked while it fades out
const hasOpened = ref(false)
const removing = ref(false)
const failed = ref(false)

watch(
  () => props.open,
  (open) => {
    if (open) {
      hasOpened.value = true
      failed.value = false
    }
  }
)

// Going Back leaves the page, dialog and all
let left = false
onUnmounted(() => {
  left = true
})

async function confirm(): Promise<void> {
  if (removing.value) return
  removing.value = true
  failed.value = false
  try {
    await props.remove()
    emit('removed')
  } catch (e) {
    if (deletesSomethingGone('DELETE', statusOf(e))) {
      emit('removed')
    } else if (left) {
      useNotificationsStore().showError(
        `“${props.title}” may not have worked. Check your login settings.`
      )
    } else {
      failed.value = true
    }
  } finally {
    removing.value = false
  }
}
</script>

<template>
  <BaseModal
    :open="open"
    :title="title"
    size="sm"
    :prevent-close="removing"
    @close="emit('close')"
  >
    <template v-if="hasOpened">
      <p class="text-ink-muted text-sm break-words">
        <slot />
      </p>
      <AlertBox v-if="failed" variant="error" class="mt-4">
        <p class="text-sm">
          The server didn't confirm this, so it may not have worked. Try again.
        </p>
      </AlertBox>
      <p v-if="offlineReason" class="text-ink-muted mt-4 text-xs">
        {{ offlineReason }}
      </p>
      <div class="mt-6 flex justify-end gap-3">
        <TextButton
          variant="secondary"
          :disabled="removing"
          @click="emit('close')"
        >
          Cancel
        </TextButton>
        <AppButton
          variant="danger"
          :loading="removing"
          :disabled="offlineReason !== null"
          @click="confirm"
        >
          {{ confirmLabel }}
        </AppButton>
      </div>
    </template>
  </BaseModal>
</template>
