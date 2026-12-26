<script setup lang="ts">
import { computed, ref } from 'vue'
import { askingToReload, queueFailedAgain } from '@/api/storageClosed'
import { restartPage } from '@/api/restartPage'
import { SignOutFailedError, useAuthStore } from '@/stores/auth'
import AlertBox from '@/components/common/AlertBox.vue'
import AppButton from '@/components/common/AppButton.vue'
import BaseModal from '@/components/common/BaseModal.vue'

// Shown once this page lost the queue (see api/storageClosed.ts), over
// whatever is open, as nothing the user does can be kept. It can be closed, as
// what they were typing is still on the page; StorageClosedNotice then stays.

const authStore = useAuthStore()
const leaving = ref(false)
const failure = ref('')

const title = computed(() => {
  if (queueFailedAgain.value) {
    return "Can't read your saved changes"
  } else {
    return "Your changes can't be saved"
  }
})
const leaveLabel = computed(() => {
  if (authStore.isAuthenticated) {
    return 'Sign out'
  } else {
    return 'Delete them'
  }
})

function question(): string {
  if (authStore.isAuthenticated) {
    return "This device can't read your saved changes. Any that weren't sent yet will be lost if you sign out."
  } else {
    return "This device can't read the changes saved on it. Any that weren't sent yet will be lost if you delete them."
  }
}

async function leave(): Promise<void> {
  if (window.confirm(question())) {
    leaving.value = true
    failure.value = ''
    try {
      await authStore.leaveWithoutQueue()
    } catch (error) {
      if (error instanceof SignOutFailedError) {
        failure.value =
          "Couldn't reach the server, so you're still signed in and nothing was deleted. Connect to the internet and try again."
      } else {
        throw error
      }
    } finally {
      leaving.value = false
    }
  }
}
</script>

<template>
  <BaseModal
    :open="askingToReload"
    :title="title"
    size="sm"
    @close="askingToReload = false"
  >
    <div class="text-ink-muted space-y-3 text-sm">
      <p v-if="queueFailedAgain">
        Reloading didn't help. You can try once more, or
        {{ leaveLabel.toLowerCase() }} to start afresh. Changes that weren't
        sent yet will then be lost.
      </p>
      <p v-else>
        The app lost access to the storage of this device. Reload it to try
        again. If you're still typing something, close this message and copy it
        first.
      </p>
      <AlertBox v-if="failure">
        {{ failure }}
      </AlertBox>
    </div>
    <div class="mt-6 flex justify-end gap-3">
      <AppButton
        v-if="queueFailedAgain"
        variant="secondary"
        :loading="leaving"
        loading-label="Deleting…"
        @click="leave"
      >
        {{ leaveLabel }}
      </AppButton>
      <AppButton :disabled="leaving" @click="restartPage()"> Reload </AppButton>
    </div>
  </BaseModal>
</template>
