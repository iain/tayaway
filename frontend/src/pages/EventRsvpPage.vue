<script setup lang="ts">
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute } from 'vue-router'
import {
  ArrowDownTrayIcon,
  CalendarDaysIcon,
  ClockIcon,
  UserGroupIcon,
} from '@heroicons/vue/24/outline'
import { useAuthStore } from '@/stores/auth'
import { useHydratedEvent } from '@/composables/useHydratedEvent'
import { isPollActive } from '@/utils/poll'
import { eventHasDates } from '@/utils/event'
import { generateIcs, downloadIcs } from '@/utils/ics'
import { useEventsStore } from '@/stores'
import { useObjectPoolStore } from '@/stores/objectPool'
import RsvpSection from '@/components/events/RsvpSection.vue'
import BaseModal from '@/components/common/BaseModal.vue'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import { can } from '@/composables/usePermission'

const route = useRoute()
const authStore = useAuthStore()
const { currentUserId } = storeToRefs(authStore)

const eventId = computed(() => route.params.id as string)

const { event, isLoading } = useHydratedEvent(eventId)

const canEditEvent = computed(() => can(event.value?.permissions, 'edit'))

const eventsStore = useEventsStore()
const { loading } = storeToRefs(eventsStore)
const datesBlockedOpen = ref(false)

const pool = useObjectPoolStore()
const hasExpenses = computed(() => {
  return pool.getAll('expense').some((e) => e.eventId === eventId.value)
})

// Inline date editing
const showDateForm = ref(false)
const editStartDate = ref('')
const editEndDate = ref('')

let seen = event.value

function openDatesEdit(): void {
  if (hasExpenses.value) {
    datesBlockedOpen.value = true
    return
  }
  seen = event.value
  editStartDate.value = event.value?.startDate ?? ''
  editEndDate.value = event.value?.endDate ?? ''
  showDateForm.value = true
}

async function saveDates(): Promise<void> {
  if (!event.value || loading.value) return
  await eventsStore.updateEvent(
    eventId.value,
    {
      startDate: editStartDate.value || undefined,
      endDate: editEndDate.value || undefined,
    },
    seen
  )
  showDateForm.value = false
}

function handleDownloadIcs(): void {
  if (!event.value) return
  const e = event.value
  const content = generateIcs({
    uid: e.id,
    summary: e.name,
    description: e.description,
    startDate: e.startDate,
    endDate: e.endDate,
    location: e.locationName,
    createdAt: e.createdAt,
  })
  const filename =
    e.name
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase() + '.ics'
  downloadIcs(filename, content)
}
</script>

<template>
  <div>
    <div v-if="isLoading" class="text-ink-muted">Loading…</div>
    <div v-else-if="!event" class="text-ink-muted">Event not found</div>

    <div v-else>
      <PageHeader title="RSVP" size="sm" :icon="UserGroupIcon" />

      <!-- Poll still active: show empty state -->
      <EmptyState
        v-if="isPollActive(event.datePoll)"
        :icon="ClockIcon"
        heading="Voting in progress"
        description="A date poll is open and members are voting. RSVP will be available once dates are confirmed."
      >
        <router-link
          :to="`/events/${event.id}/planning`"
          class="text-sm text-cyan-700 hover:text-cyan-800 dark:text-cyan-400 dark:hover:text-cyan-300"
        >
          Go to Planning
        </router-link>
      </EmptyState>

      <!-- Event has dates: show RSVP section -->
      <template v-else-if="eventHasDates(event)">
        <RsvpSection :event="event" :current-user-id="currentUserId" />
        <div class="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2">
          <TextButton @click="handleDownloadIcs">
            <ArrowDownTrayIcon class="size-4" />
            Add to calendar
          </TextButton>
          <router-link
            :to="`/events/${event.id}/days`"
            class="text-sm text-cyan-700 underline hover:text-cyan-800 dark:text-cyan-400 dark:hover:text-cyan-300"
          >
            See who's there each day
          </router-link>
        </div>
      </template>

      <!-- No dates yet: show empty state with inline date form -->
      <EmptyState
        v-else
        :icon="CalendarDaysIcon"
        heading="No dates confirmed yet"
        description="Once the event dates have been decided, you'll be able to RSVP here."
      >
        <div class="flex flex-col items-center gap-3">
          <router-link
            :to="`/events/${event.id}/planning`"
            class="text-sm font-medium text-cyan-700 hover:text-cyan-800 dark:text-cyan-400 dark:hover:text-cyan-300"
          >
            Go to Planning
          </router-link>

          <template v-if="canEditEvent">
            <form
              v-if="showDateForm"
              class="flex flex-wrap items-end justify-center gap-3"
              @submit.prevent="saveDates"
            >
              <div>
                <label
                  for="rsvp-start-date"
                  class="text-ink-muted mb-1 block text-xs font-medium"
                >
                  Start date
                </label>
                <input
                  id="rsvp-start-date"
                  v-model="editStartDate"
                  type="date"
                  :disabled="loading"
                  class="bg-surface-sunken text-ink outline-line focus:outline-focus rounded-md px-3 py-1.5 text-sm outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 dark:[color-scheme:dark]"
                />
              </div>
              <div>
                <label
                  for="rsvp-end-date"
                  class="text-ink-muted mb-1 block text-xs font-medium"
                >
                  End date
                </label>
                <input
                  id="rsvp-end-date"
                  v-model="editEndDate"
                  type="date"
                  :disabled="loading"
                  class="bg-surface-sunken text-ink outline-line focus:outline-focus rounded-md px-3 py-1.5 text-sm outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 dark:[color-scheme:dark]"
                />
              </div>
              <AppButton type="submit" size="sm" :loading="loading">
                Save
              </AppButton>
              <TextButton
                variant="secondary"
                :disabled="loading"
                @click="showDateForm = false"
              >
                Cancel
              </TextButton>
            </form>
            <TextButton v-else variant="secondary" @click="openDatesEdit">
              or set dates directly
            </TextButton>
          </template>
        </div>
      </EmptyState>

      <BaseModal
        :open="datesBlockedOpen"
        title="Can't change dates"
        @close="datesBlockedOpen = false"
      >
        <p class="text-ink-muted">
          This event has expenses tied to the current dates. Delete or adjust
          the expenses first, then you can change the event dates.
        </p>
        <div class="mt-6 flex justify-end">
          <AppButton variant="secondary" @click="datesBlockedOpen = false">
            Got it
          </AppButton>
        </div>
      </BaseModal>
    </div>
  </div>
</template>
