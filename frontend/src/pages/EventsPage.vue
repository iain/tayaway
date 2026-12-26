<script setup lang="ts">
import { useCollectionReady } from '@/composables/useCollectionReady'
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ArchiveBoxIcon,
  BoltIcon,
  CalendarDaysIcon,
  ClockIcon,
  HandRaisedIcon,
  PlusIcon,
} from '@heroicons/vue/24/outline'
import { formatDateRange } from '@/utils/date'
import { hasArea } from '@/utils/workspaceAreas'
import { useWorkspaceStore } from '@/stores'
import { useEventsList } from '@/composables/useEventsList'
import CreateEventWizard from '@/components/events/CreateEventWizard.vue'
import EventListItem from '@/components/events/EventListItem.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import SectionHeading from '@/components/common/SectionHeading.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import DateRangeDisplay from '@/components/common/DateRangeDisplay.vue'
import AppButton from '@/components/common/AppButton.vue'

const route = useRoute()
const router = useRouter()

const showWizard = ref(false)

// In the address, so that it survives a reload for a new version. Taken out
// again, as going back or reloading shouldn't open it a second time.
//
// Not without events: the layout goes to another page then, and a change of
// address here would stop it.
watch(
  () => route.query.new,
  (asked) => {
    const hasEventsOn = hasArea(useWorkspaceStore().currentWorkspace, 'events')
    if (asked !== undefined && hasEventsOn) {
      const query = { ...route.query }
      delete query.new
      showWizard.value = true
      void router.replace({ path: route.path, query })
    }
  },
  { immediate: true }
)

const {
  currentEvents,
  upcomingEvents,
  pastEvents,
  planningEvents,
  hasEvents,
  getEventOwner,
  getDateRanges,
} = useEventsList()

function getOwnerName(userId: string): string {
  const owner = getEventOwner(userId)
  return owner?.name || owner?.email || 'Unknown'
}

function handleView(id: string): void {
  void router.push(`/events/${id}`)
}

function formatDateRangeSummary(
  ranges: { startDate: string; endDate: string }[]
): string {
  if (ranges.length === 0) return 'No dates'
  if (ranges.length === 1)
    return formatDateRange(ranges[0]!.startDate, ranges[0]!.endDate)
  return `${ranges.length} date ranges`
}

// Not "empty" before the events have arrived (SYNC-G-205)
const collectionReady = useCollectionReady('event')
</script>

<template>
  <div>
    <PageHeader
      title="Events"
      data-testid="page-title"
      :icon="CalendarDaysIcon"
    >
      <AppButton data-testid="new-event-button" @click="showWizard = true">
        <PlusIcon class="size-5" />
        New Event
      </AppButton>
    </PageHeader>

    <p
      v-if="!hasEvents && !collectionReady"
      class="text-ink-muted text-sm"
      data-testid="events-loading"
    >
      Loading events…
    </p>

    <EmptyState
      v-else-if="!hasEvents"
      :icon="CalendarDaysIcon"
      heading="No events yet"
      description="Create an event to start planning dates, splitting costs, and organising your group."
    >
      <AppButton @click="showWizard = true">
        <PlusIcon class="size-5" />
        New Event
      </AppButton>
    </EmptyState>

    <div v-else data-testid="events-list" class="space-y-8">
      <section
        v-if="currentEvents.length > 0"
        data-testid="happening-now-section"
      >
        <SectionHeading :icon="BoltIcon" title="Happening Now" />
        <ul class="space-y-4">
          <EventListItem
            v-for="event in currentEvents"
            :key="event.id"
            :event="event"
            :owner-name="getOwnerName(event.userId)"
            @click="handleView(event.id)"
          >
            <template #meta>
              <span class="inline-flex items-center gap-1">
                <CalendarDaysIcon
                  class="size-4 text-amber-600 dark:text-amber-400"
                />
                <DateRangeDisplay
                  :start-date="event.startDate!"
                  :end-date="event.endDate!"
                />
              </span>
            </template>
          </EventListItem>
        </ul>
      </section>

      <section v-if="upcomingEvents.length > 0" data-testid="upcoming-section">
        <SectionHeading :icon="ClockIcon" title="Upcoming" />
        <ul class="space-y-4">
          <EventListItem
            v-for="event in upcomingEvents"
            :key="event.id"
            :event="event"
            :owner-name="getOwnerName(event.userId)"
            @click="handleView(event.id)"
          >
            <template #meta>
              <span class="inline-flex items-center gap-1">
                <CalendarDaysIcon
                  class="size-4 text-amber-600 dark:text-amber-400"
                />
                <DateRangeDisplay
                  :start-date="event.startDate!"
                  :end-date="event.endDate!"
                />
              </span>
            </template>
          </EventListItem>
        </ul>
      </section>

      <section v-if="planningEvents.length > 0">
        <SectionHeading :icon="HandRaisedIcon" title="Planning" />
        <ul class="space-y-4">
          <EventListItem
            v-for="event in planningEvents"
            :key="event.id"
            :event="event"
            :owner-name="getOwnerName(event.userId)"
            @click="handleView(event.id)"
          >
            <template #meta>
              <span>{{ formatDateRangeSummary(getDateRanges(event.id)) }}</span>
            </template>
          </EventListItem>
        </ul>
      </section>

      <section v-if="pastEvents.length > 0">
        <SectionHeading :icon="ArchiveBoxIcon" title="Past" />
        <ul class="space-y-4">
          <EventListItem
            v-for="event in pastEvents"
            :key="event.id"
            :event="event"
            :owner-name="getOwnerName(event.userId)"
            @click="handleView(event.id)"
          >
            <template #meta>
              <span class="inline-flex items-center gap-1">
                <CalendarDaysIcon
                  class="size-4 text-amber-600 dark:text-amber-400"
                />
                <DateRangeDisplay
                  :start-date="event.startDate!"
                  :end-date="event.endDate!"
                />
              </span>
            </template>
          </EventListItem>
        </ul>
      </section>
    </div>

    <CreateEventWizard :open="showWizard" @close="showWizard = false" />
  </div>
</template>
