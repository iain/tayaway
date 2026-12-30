<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useEventLinkStore } from '@/stores/eventLink'
import { useObjectPoolStore } from '@/stores/objectPool'
import ChoreRosterSection from '@/components/chores/ChoreRosterSection.vue'
import EventNotFound from '@/components/events/EventNotFound.vue'

const route = useRoute()

const eventId = computed(() => route.params.id as string)

const pool = useObjectPoolStore()
const eventLinkStore = useEventLinkStore()
const event = computed(() => pool.get('event', eventId.value))
const isFinding = computed(() => eventLinkStore.isFinding(eventId.value))
</script>

<template>
  <!-- The roster says itself when it's still loading -->
  <ChoreRosterSection v-if="event" :event-id="eventId" title="Chores" />
  <div v-else-if="isFinding" class="text-ink-muted">Loading…</div>
  <EventNotFound v-else :event-id="eventId" />
</template>
