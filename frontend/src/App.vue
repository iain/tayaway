<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { RouterView } from 'vue-router'
import { useAuthStore } from '@/stores'
import { watchForAccountChange } from '@/api/accountWatch'
import { checkPush, pushOn } from '@/api/pushSubscription'
import { startSync } from '@/api/startSync'
import { queueClosed } from '@/api/storageClosed'
import { updateRequired } from '@/api/updateRequired'
import QueueClosedDialog from '@/components/common/QueueClosedDialog.vue'
import StorageClosedNotice from '@/components/common/StorageClosedNotice.vue'
import ToastContainer from '@/components/common/ToastContainer.vue'
import UpdateRequiredOverlay from '@/components/common/UpdateRequiredOverlay.vue'

const authStore = useAuthStore()
const { initialized } = storeToRefs(authStore)

onUnmounted(watchForAccountChange())

// At each start and each sign-in
watch(
  () => authStore.currentUserId,
  (userId) => {
    pushOn.value = null
    if (userId) {
      void checkPush()
    }
  },
  { immediate: true }
)

onMounted(async () => {
  await authStore.initialize()
  if (authStore.isAuthenticated) {
    await startSync()
  }
})
</script>

<template>
  <StorageClosedNotice v-if="queueClosed" />
  <RouterView v-if="initialized" />
  <div
    v-else
    class="bg-surface-page flex min-h-screen flex-col items-center justify-center"
  >
    <div
      class="inline-block h-10 w-10 animate-spin rounded-full border-4 border-amber-600 border-t-transparent"
    />
    <p class="text-ink-placeholder mt-3 text-sm">Loading...</p>
  </div>
  <ToastContainer />
  <QueueClosedDialog v-if="queueClosed && !updateRequired" />
  <UpdateRequiredOverlay v-if="updateRequired" />
</template>
