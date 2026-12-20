<script setup lang="ts">
import { computed, ref } from 'vue'
import AppButton from '@/components/common/AppButton.vue'
import { appVersion } from '@/api/appVersion'
import { applyPendingUpdate, updateReady } from '@/api/autoUpdate'
import { checkForUpdate, type UpdateCheck } from '@/api/swUpdate'

// Which version this device runs, and a way to update it now. An installed
// app on an iPhone has no reload of its own, and an update otherwise waits
// for a quiet moment, which never comes while this screen is open.

type Phase = 'idle' | 'checking' | 'downloading' | 'updating' | UpdateCheck

const version = appVersion()
const phase = ref<Phase>('idle')

// A downloaded version is offered once onNeedRefresh reports it; until
// then it still reads as downloading
const MESSAGES: Record<Phase, string> = {
  idle: '',
  checking: '',
  downloading: 'Downloading the new version…',
  downloaded: 'Downloading the new version…',
  updating: 'Restarting with the new version…',
  none: 'This is the newest version.',
  failed: "Couldn't check for updates. Try again when you're online.",
  'download-failed': "The new version didn't finish downloading. Try again.",
  unsupported: "This browser can't check for updates.",
}

const offersUpdate = computed(
  () => updateReady.value || phase.value === 'updating'
)

const message = computed(() => {
  if (updateReady.value) {
    return 'A new version is ready.'
  } else {
    return MESSAGES[phase.value]
  }
})

const busyLabel = computed(() => {
  if (phase.value === 'checking') {
    return 'Checking…'
  } else if (phase.value === 'downloading' || phase.value === 'downloaded') {
    return 'Downloading…'
  } else {
    return null
  }
})

async function check(): Promise<void> {
  phase.value = 'checking'
  phase.value = await checkForUpdate(() => {
    phase.value = 'downloading'
  })
}

// Unsaved changes wait in the queue and are sent after the reload
function updateNow(): void {
  phase.value = 'updating'
  applyPendingUpdate()
}
</script>

<template>
  <div class="flex items-center justify-between gap-3">
    <div class="min-w-0">
      <p class="text-ink font-medium">Version {{ version }}</p>
      <!-- Always there: a live region announces changes only once it exists -->
      <p class="text-ink-muted text-xs" aria-live="polite">{{ message }}</p>
    </div>
    <AppButton
      v-if="offersUpdate"
      class="shrink-0 whitespace-nowrap"
      data-testid="update-now"
      :loading="phase === 'updating'"
      loading-label="Updating…"
      size="sm"
      @click="updateNow"
    >
      Update now
    </AppButton>
    <AppButton
      v-else
      class="shrink-0 whitespace-nowrap"
      data-testid="check-for-updates"
      :loading="busyLabel !== null"
      :loading-label="busyLabel ?? undefined"
      size="sm"
      variant="secondary"
      @click="check"
    >
      Check for updates
    </AppButton>
  </div>
</template>
