<script setup lang="ts">
import { useEventLinkStore } from '@/stores/eventLink'

// An event this device lacks may exist all the same: without a connection the
// server can't be asked.
defineProps<{ eventId: string }>()

const eventLinkStore = useEventLinkStore()
</script>

<template>
  <div role="status" class="text-ink-muted">
    <template v-if="eventLinkStore.isWaitingForConnection(eventId)">
      Waiting for a connection…
    </template>
    <template v-else>Event not found</template>
  </div>
</template>
