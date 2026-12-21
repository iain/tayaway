<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useHydratedEvent } from '@/composables/useHydratedEvent'
import ChoreRosterSection from '@/components/chores/ChoreRosterSection.vue'

const route = useRoute()

const eventId = computed(() => route.params.id as string)
const { event, isLoading } = useHydratedEvent(eventId)
</script>

<template>
  <!-- The roster says itself when it's still loading -->
  <ChoreRosterSection v-if="event" :event-id="eventId" title="Chores" />
  <div v-else-if="isLoading" class="text-ink-muted">Loading…</div>
  <div v-else class="text-ink-muted">Event not found</div>
</template>
