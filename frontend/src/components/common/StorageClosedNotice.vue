<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue'
import { queueClosed } from '@/api/storageClosed'
import { restartPage } from '@/api/restartPage'
import AppButton from '@/components/common/AppButton.vue'

// Shown once this page lost its storage (see api/storageClosed.ts). It has
// no close button, since only a reload brings the storage back, and doesn't
// reload by itself, so nobody loses what they are typing. For the
// same reason it pushes the page down rather than covering it.

const notice = useTemplateRef('notice')

// The navigation bar and the task sheet have a fixed place on the screen, so
// they need to know what to stay below
const HEIGHT = '--storage-notice-height'
const page = document.documentElement.style
const observer = new ResizeObserver(() => {
  page.setProperty(HEIGHT, `${notice.value?.offsetHeight}px`)
})
onMounted(() => observer.observe(notice.value!))
onBeforeUnmount(() => {
  observer.disconnect()
  page.removeProperty(HEIGHT)
})
</script>

<template>
  <div
    ref="notice"
    role="alert"
    class="bg-state-danger-fill text-state-danger-ink sticky top-0 z-50 flex items-center justify-between gap-x-4 px-4 py-2 text-sm font-medium sm:px-6"
  >
    <p v-if="queueClosed">
      Your changes can't be saved right now. Copy anything you're still typing,
      then reload the app.
    </p>
    <p v-else>
      This device stopped storing your latest data, so you may miss it when
      you're offline. Reload the app when you can.
    </p>
    <AppButton class="shrink-0" size="sm" @click="restartPage()">
      Reload
    </AppButton>
  </div>
</template>
