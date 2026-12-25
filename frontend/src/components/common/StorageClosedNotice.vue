<script setup lang="ts">
import { restartPage } from '@/api/restartPage'
import AppButton from '@/components/common/AppButton.vue'

// Shown once this page lost its storage (see api/storageClosed.ts). It has
// no close button, since changes can't be saved until the app reloads, and
// doesn't reload by itself, so nobody loses what they are typing. For the
// same reason it pushes the page down rather than covering it.
</script>

<template>
  <div
    role="alert"
    class="bg-state-danger-fill text-state-danger-ink sticky top-0 z-50 flex items-center justify-between gap-x-4 px-4 py-2 text-sm font-medium sm:px-6"
  >
    <p>
      Your changes can't be saved right now. Copy anything you're still typing,
      then reload the app.
    </p>
    <AppButton class="shrink-0" size="sm" @click="restartPage()">
      Reload
    </AppButton>
  </div>
</template>
