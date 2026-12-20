<script setup lang="ts">
import { computed, ref } from 'vue'
import AppButton from '@/components/common/AppButton.vue'
import { appVersion } from '@/api/appVersion'
import { applyPendingUpdate, updateReady } from '@/api/autoUpdate'
import { checkForUpdate, type UpdateCheck } from '@/api/swUpdate'

// Which version this device runs, and a way to update it now. An installed
// app on an iPhone has no reload of its own, and an update otherwise waits
// for a quiet moment, which never comes while this screen is open.

const version = appVersion()
const checking = ref(false)
const found = ref<UpdateCheck | null>(null)

const CHECKED: Record<UpdateCheck, string> = {
  found: 'Downloading the new version…',
  none: 'This is the newest version.',
  failed: "Couldn't check for updates. Try again when you're online.",
}

const checked = computed(() => {
  if (found.value) {
    return CHECKED[found.value]
  } else {
    return null
  }
})

async function check(): Promise<void> {
  checking.value = true
  found.value = await checkForUpdate()
  checking.value = false
}

// Unsaved changes wait in the queue and are sent after the reload
function updateNow(): void {
  const { pathname, search, hash } = window.location
  applyPendingUpdate(pathname + search + hash)
}
</script>

<template>
  <div class="flex items-center justify-between gap-3">
    <div class="min-w-0">
      <p class="text-ink font-medium">Version {{ version }}</p>
      <p v-if="updateReady" class="text-ink-muted text-xs">
        A new version is ready.
      </p>
      <p v-else-if="checked" class="text-ink-muted text-xs" aria-live="polite">
        {{ checked }}
      </p>
    </div>
    <AppButton
      v-if="updateReady"
      class="shrink-0 whitespace-nowrap"
      data-testid="update-now"
      size="sm"
      @click="updateNow"
    >
      Update now
    </AppButton>
    <AppButton
      v-else
      class="shrink-0 whitespace-nowrap"
      data-testid="check-for-updates"
      :disabled="checking || found === 'found'"
      size="sm"
      variant="secondary"
      @click="check"
    >
      Check for updates
    </AppButton>
  </div>
</template>
