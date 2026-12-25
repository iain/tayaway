<script setup lang="ts">
import { ExclamationCircleIcon } from '@heroicons/vue/24/outline'
import { restartPage } from '@/api/restartPage'
import AppButton from '@/components/common/AppButton.vue'

// Shown once this page lost its storage (see api/storageClosed.ts). It has
// no close button, since nothing is saved until the app reloads, and doesn't
// reload by itself, so nobody loses what they are typing.
</script>

<template>
  <div
    role="alert"
    class="bg-surface ring-ring-hairline pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg p-4 shadow-lg ring-1"
  >
    <ExclamationCircleIcon
      class="size-6 shrink-0 text-red-500 dark:text-red-400"
      aria-hidden="true"
    />
    <div class="pt-0.5">
      <p class="text-label text-ink">
        This device closed the app's storage, so changes may not be saved until
        you reload.
      </p>
      <AppButton class="mt-3" size="sm" @click="restartPage()"
        >Reload</AppButton
      >
    </div>
  </div>
</template>
