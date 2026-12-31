<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useRouter } from 'vue-router'
import {
  ArrowDownTrayIcon,
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GlobeAltIcon,
  MapPinIcon,
  PencilIcon,
  TrashIcon,
} from '@heroicons/vue/24/outline'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import IconButton from '@/components/common/IconButton.vue'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import { useEditor } from '@/composables/useEditor'
import { useHydratedEvent } from '@/composables/useHydratedEvent'
import { eventHasDates } from '@/utils/event'
import DateRangeDisplay from '@/components/common/DateRangeDisplay.vue'
import BaseModal from '@/components/common/BaseModal.vue'
import StaticMap from '@/components/common/StaticMap.vue'
import EditorError from '@/components/form/EditorError.vue'
import LocationInput from '@/components/form/LocationInput.vue'
import TimezoneSelect from '@/components/form/TimezoneSelect.vue'
import EventNotFound from '@/components/events/EventNotFound.vue'
import { useEventsStore } from '@/stores'
import { timezoneForCoordinates, effectiveEventZone } from '@/utils/geoTimezone'
import type { UpdateEventRequest } from '@/types'
import { useObjectPoolStore } from '@/stores/objectPool'
import { localIsoDate } from '@/utils/date'
import { useCalendar } from '@/composables/useCalendar'
import { generateIcs, downloadIcs } from '@/utils/ics'
import { can } from '@/composables/usePermission'
import { TEXT_LIMITS } from '@/constants/limits'

const route = useRoute()
const router = useRouter()
const eventId = computed(() => route.params.id as string)
const { event, isLoading } = useHydratedEvent(eventId)

const canEdit = computed(() => can(event.value?.permissions, 'edit'))
const canDelete = computed(() => can(event.value?.permissions, 'delete'))

const eventsStore = useEventsStore()

const pool = useObjectPoolStore()
const hasExpenses = computed(() => {
  return pool.getAll('expense').some((e) => e.eventId === eventId.value)
})

const mapsUrl = computed(() => {
  if (event.value?.latitude == null || event.value?.longitude == null)
    return null
  return `https://maps.google.com/?q=${event.value.latitude},${event.value.longitude}`
})

const datesBlockedOpen = ref(false)
const showRsvpWarning = ref(false)

const eventAttendances = computed(() =>
  pool.getAll('attendance').filter((a) => a.eventId === eventId.value)
)

// Rows a date change would reset: any answered attendance (member or guest).
const answeredCount = computed(
  () => eventAttendances.value.filter((a) => a.status !== 'pending').length
)

// Delete event
const showDeleteConfirm = ref(false)
const deleting = ref(false)

const eventVoteCount = computed(() => {
  const dateRangeIds = new Set(
    pool
      .getAll('dateRange')
      .filter((dr) => {
        const poll = pool.getAll('datePoll').find((p) => p.id === dr.datePollId)
        return poll?.eventId === eventId.value
      })
      .map((dr) => dr.id)
  )
  return pool.getAll('vote').filter((v) => dateRangeIds.has(v.dateRangeId))
    .length
})

const hasChoreRoster = computed(() =>
  pool.getAll('choreRoster').some((r) => r.eventId === eventId.value)
)

const deleteSummary = computed(() => {
  const parts: string[] = []
  const rsvpCount = answeredCount.value
  const voteCount = eventVoteCount.value
  if (rsvpCount > 0)
    parts.push(`${rsvpCount} ${rsvpCount === 1 ? 'RSVP' : 'RSVPs'}`)
  if (voteCount > 0)
    parts.push(`${voteCount} ${voteCount === 1 ? 'vote' : 'votes'}`)
  if (hasChoreRoster.value) parts.push('the chore roster')
  return parts
})

async function handleDeleteEvent(): Promise<void> {
  if (deleting.value) return
  deleting.value = true
  const deletedId = eventId.value
  try {
    await eventsStore.deleteEvent(deletedId)
    showDeleteConfirm.value = false
    // Also from its other pages, but not once you've gone elsewhere
    if (eventId.value === deletedId) {
      void router.push('/events')
    }
  } catch {
    // Error handled by store
  } finally {
    deleting.value = false
  }
}

const { formatDateDisplay } = useCalendar()

const nameInput = useTemplateRef<HTMLInputElement>('nameInput')
const descriptionInput = useTemplateRef<HTMLTextAreaElement>('descriptionInput')
const locationInput =
  useTemplateRef<InstanceType<typeof LocationInput>>('locationInput')
const timezoneInput =
  useTemplateRef<InstanceType<typeof TimezoneSelect>>('timezoneInput')

function update(changes: UpdateEventRequest, seen: UpdateEventRequest) {
  return eventsStore.updateEvent(eventId.value, changes, seen)
}

// Each field is edited and saved on its own, and several can be open at once
const nameEditor = useEditor({
  values: () => ({ name: event.value?.name ?? '' }),
  tidy: ({ name }) => ({ name: name.trim() }),
  save: update,
  focus: () => nameInput.value?.focus(),
})
const descriptionEditor = useEditor({
  values: () => ({ description: event.value?.description ?? '' }),
  tidy: ({ description }) => ({ description: description.trim() }),
  save: ({ description }, seen) =>
    update({ description: description || null }, seen),
  focus: () => descriptionInput.value?.focus(),
})
const datesEditor = useEditor({
  values: () => ({
    startDate: event.value?.startDate ?? null,
    endDate: event.value?.endDate ?? null,
  }),
  groups: [['startDate', 'endDate']],
  save: update,
})
const locationEditor = useEditor({
  values: () => ({
    locationName: event.value?.locationName ?? '',
    latitude: event.value?.latitude ?? null,
    longitude: event.value?.longitude ?? null,
    timezone: event.value?.timezone ?? '',
  }),
  groups: [['locationName', 'latitude', 'longitude']],
  isSearch: true,
  save: async ({ locationName, latitude, longitude }, seen) => {
    const place = { locationName: locationName || null, latitude, longitude }
    const isAt = (known?: UpdateEventRequest) =>
      known?.latitude === latitude && known?.longitude === longitude

    // Another place moves the zone with it, when it has one
    let timezone: string | undefined
    if (!isAt(seen)) {
      timezone = timezoneForCoordinates(latitude, longitude) ?? undefined
    } else if (!isAt(event.value)) {
      // Back to the place its user saw, from where someone else moved it
      timezone = seen.timezone || undefined
    }
    await update({ ...place, timezone }, seen)
    if (timezone && !timezoneEditor.isChanged()) {
      // It shows the zone from before
      timezoneEditor.cancel()
    }
  },
  focus: () => locationInput.value?.focus(),
})
const timezoneEditor = useEditor({
  values: () => ({ timezone: event.value?.timezone ?? '' }),
  isSearch: true,
  // "" is "Automatic": the zone its hint shows
  save: ({ timezone }, seen) =>
    update(
      { timezone: timezone || editEffectiveTimezone.value || undefined },
      seen
    ),
  focus: () => timezoneInput.value?.focus(),
})

// The zone of the event's current location, or else of its workspace: what the
// "Automatic" option stands for, also shown as its hint.
const editEffectiveTimezone = computed(() =>
  effectiveEventZone(
    event.value?.latitude,
    event.value?.longitude,
    event.value?.workspace?.timezone
  )
)

// Calendar navigation for date editing
const hoverDate = ref<string | null>(null)
const calYear = ref(new Date().getFullYear())
const calMonth = ref(new Date().getMonth())

const rightYear = computed(() =>
  calMonth.value === 11 ? calYear.value + 1 : calYear.value
)
const rightMonth = computed(() => (calMonth.value + 1) % 12)

function calPrev(): void {
  if (calMonth.value === 0) {
    calMonth.value = 11
    calYear.value--
  } else {
    calMonth.value--
  }
}

function calNext(): void {
  if (calMonth.value === 11) {
    calMonth.value = 0
    calYear.value++
  } else {
    calMonth.value++
  }
}

function handleDateSelect(dateString: string): void {
  const { draft } = datesEditor
  if (!draft.startDate || draft.endDate) {
    draft.startDate = dateString
    draft.endDate = null
  } else if (dateString < draft.startDate) {
    draft.endDate = draft.startDate
    draft.startDate = dateString
  } else {
    draft.endDate = dateString
  }
}

const dateSelectionText = computed(() => {
  const { startDate, endDate } = datesEditor.draft
  if (startDate && endDate) {
    return `${formatDateDisplay(startDate)} — ${formatDateDisplay(endDate)}`
  }
  if (startDate) {
    return `${formatDateDisplay(startDate)} — pick end date`
  }
  return 'Pick start date'
})

const canSaveDates = computed(
  () => !!datesEditor.draft.startDate && !!datesEditor.draft.endDate
)

function openDates(): void {
  if (hasExpenses.value) {
    datesBlockedOpen.value = true
  } else {
    hoverDate.value = null
    showMonthOf(event.value?.startDate ?? localIsoDate())
    datesEditor.open()
  }
}

function showMonthOf(date: string): void {
  const [year, month] = date.split('-').map(Number) as [number, number]
  calYear.value = year
  calMonth.value = month - 1
}

watch(
  () => event.value?.startDate,
  (startDate) => {
    if (startDate && !datesEditor.isChanged()) {
      showMonthOf(startDate)
    }
  }
)

async function saveName(): Promise<void> {
  if (nameEditor.draft.name.trim()) {
    await nameEditor.save()
  }
}

async function saveDates(): Promise<void> {
  if (datesEditor.isChanged() && answeredCount.value > 0) {
    showRsvpWarning.value = true
  } else {
    await datesEditor.save()
  }
}

// The server resets the answers along with the dates (doc/attendances.md
// phase 6): the warning only asks whether that's all right
async function saveDatesAndResetAnswers(): Promise<void> {
  await datesEditor.save()
  showRsvpWarning.value = false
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
  <div v-if="isLoading" class="text-ink-muted">Loading…</div>
  <EventNotFound v-else-if="!event" :event-id="eventId" />

  <div v-else class="flex flex-col lg:flex-row lg:gap-8">
    <!-- Left column: event details -->
    <div class="min-w-0 flex-1">
      <!-- Name -->
      <div v-if="nameEditor.isOpen">
        <form class="flex items-center gap-2" @submit.prevent="saveName">
          <input
            ref="nameInput"
            v-model="nameEditor.draft.name"
            type="text"
            aria-label="Event name"
            placeholder="Event name"
            :maxlength="TEXT_LIMITS.name"
            :disabled="nameEditor.saving"
            data-testid="edit-name-input"
            class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-2 text-2xl font-bold tracking-tight outline-1 -outline-offset-1 placeholder:font-normal focus:outline-2 focus:outline-offset-2 sm:text-3xl"
            @keyup.escape="nameEditor.cancel()"
          />
          <AppButton
            type="submit"
            size="sm"
            :disabled="!nameEditor.draft.name.trim()"
            :loading="nameEditor.saving"
          >
            Save
          </AppButton>
          <TextButton
            variant="secondary"
            :disabled="nameEditor.saving"
            @click="nameEditor.cancel()"
          >
            Cancel
          </TextButton>
        </form>
        <EditorError :message="nameEditor.error" />
      </div>
      <div v-else class="group flex items-start gap-0.5">
        <h1
          class="text-ink text-2xl font-bold tracking-tight sm:text-3xl lg:text-4xl"
        >
          {{ event.name }}
        </h1>
        <IconButton
          v-if="canEdit"
          hover-reveal
          label="Edit name"
          data-testid="edit-name-button"
          class="-mt-1.5 shrink-0 sm:mt-2"
          @click="nameEditor.open()"
        >
          <PencilIcon class="size-5" />
        </IconButton>
      </div>

      <!-- Description -->
      <div v-if="descriptionEditor.isOpen" class="mt-3">
        <form @submit.prevent="descriptionEditor.save()">
          <textarea
            ref="descriptionInput"
            v-model="descriptionEditor.draft.description"
            aria-label="Description"
            placeholder="Add a description..."
            rows="3"
            :maxlength="TEXT_LIMITS.longText"
            :disabled="descriptionEditor.saving"
            data-testid="edit-description-input"
            class="bg-surface-sunken outline-line placeholder:text-ink-placeholder focus:outline-focus text-ink-muted w-full rounded-md px-3 py-2 text-xl outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2"
            @keyup.escape="descriptionEditor.cancel()"
          />
          <div class="mt-2 flex items-center gap-2">
            <AppButton
              type="submit"
              size="sm"
              :loading="descriptionEditor.saving"
            >
              Save
            </AppButton>
            <TextButton
              variant="secondary"
              :disabled="descriptionEditor.saving"
              @click="descriptionEditor.cancel()"
            >
              Cancel
            </TextButton>
          </div>
        </form>
        <EditorError :message="descriptionEditor.error" />
      </div>
      <div v-else class="group mt-3 flex items-start gap-0.5">
        <p v-if="event.description" class="text-ink-muted text-xl">
          {{ event.description }}
        </p>
        <p v-else-if="canEdit" class="text-ink-muted text-xl italic">
          No description
        </p>
        <IconButton
          v-if="canEdit"
          hover-reveal
          label="Edit description"
          data-testid="edit-description-button"
          class="-mt-2 shrink-0 sm:mt-1"
          @click="descriptionEditor.open()"
        >
          <PencilIcon class="size-4" />
        </IconButton>
      </div>

      <!-- Dates -->
      <BaseModal
        :open="datesEditor.isOpen"
        title="Event dates"
        size="2xl"
        :prevent-close="datesEditor.saving"
        @close="datesEditor.cancel()"
      >
        <div class="text-ink-muted mb-4 text-sm">
          {{ dateSelectionText }}
        </div>

        <div class="mb-4 flex items-center justify-between">
          <IconButton label="Previous month" @click="calPrev">
            <ChevronLeftIcon class="size-5" />
          </IconButton>
          <IconButton label="Next month" @click="calNext">
            <ChevronRightIcon class="size-5" />
          </IconButton>
        </div>

        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-8">
          <CalendarMonth
            :year="calYear"
            :month="calMonth"
            :selected-start="datesEditor.draft.startDate"
            :selected-end="datesEditor.draft.endDate"
            :hover-date="hoverDate"
            @select="handleDateSelect"
            @hover="hoverDate = $event"
          />
          <CalendarMonth
            :year="rightYear"
            :month="rightMonth"
            :selected-start="datesEditor.draft.startDate"
            :selected-end="datesEditor.draft.endDate"
            :hover-date="hoverDate"
            @select="handleDateSelect"
            @hover="hoverDate = $event"
          />
        </div>

        <EditorError :message="datesEditor.error" />
        <div class="mt-6 flex items-center justify-end gap-3">
          <TextButton
            variant="secondary"
            :disabled="datesEditor.saving"
            @click="datesEditor.cancel()"
          >
            Cancel
          </TextButton>
          <AppButton
            :disabled="!canSaveDates"
            :loading="datesEditor.saving"
            @click="saveDates"
          >
            Save
          </AppButton>
        </div>
      </BaseModal>
      <div class="group mt-4 flex items-center gap-0.5">
        <div
          v-if="eventHasDates(event)"
          class="text-ink-muted flex items-center gap-2"
        >
          <CalendarDaysIcon class="size-5 text-amber-600 dark:text-amber-400" />
          <DateRangeDisplay
            :start-date="event.startDate!"
            :end-date="event.endDate!"
          />
        </div>
        <div v-else-if="canEdit" class="text-ink-muted flex items-center gap-2">
          <CalendarDaysIcon class="size-5" />
          <span class="italic">No dates set</span>
        </div>
        <IconButton
          v-if="canEdit"
          hover-reveal
          label="Edit dates"
          data-testid="edit-dates-button"
          class="-my-2 shrink-0 sm:my-0"
          @click="openDates()"
        >
          <PencilIcon class="size-4" />
        </IconButton>
      </div>

      <!-- Location -->
      <div v-if="locationEditor.isOpen" class="mt-4">
        <LocationInput
          ref="locationInput"
          v-model="locationEditor.draft.locationName"
          aria-label="Location"
          :latitude="locationEditor.draft.latitude"
          :longitude="locationEditor.draft.longitude"
          :maxlength="TEXT_LIMITS.name"
          :disabled="locationEditor.saving"
          @update:latitude="locationEditor.draft.latitude = $event"
          @update:longitude="locationEditor.draft.longitude = $event"
        />
        <div class="mt-2 flex items-center gap-2">
          <AppButton
            size="sm"
            :loading="locationEditor.saving"
            @click="locationEditor.save()"
          >
            Save
          </AppButton>
          <TextButton
            variant="secondary"
            :disabled="locationEditor.saving"
            @click="locationEditor.cancel()"
          >
            Cancel
          </TextButton>
        </div>
        <EditorError :message="locationEditor.error" />
      </div>
      <div v-else class="group mt-4 flex items-center gap-0.5">
        <component
          :is="mapsUrl ? 'a' : 'div'"
          v-if="event.locationName"
          :href="mapsUrl ?? undefined"
          :target="mapsUrl ? '_blank' : undefined"
          :rel="mapsUrl ? 'noopener noreferrer' : undefined"
          class="text-ink-muted flex items-center gap-2"
          :class="
            mapsUrl &&
            'focus-visible:outline-focus rounded hover:text-amber-700 focus-visible:outline-2 focus-visible:outline-offset-2 dark:hover:text-amber-400'
          "
        >
          <MapPinIcon
            class="size-5 shrink-0 text-amber-600 dark:text-amber-400"
          />
          <span>{{ event.locationName }}</span>
        </component>
        <div v-else-if="canEdit" class="text-ink-muted flex items-center gap-2">
          <MapPinIcon class="size-5" />
          <span class="italic">No location set</span>
        </div>
        <IconButton
          v-if="canEdit"
          hover-reveal
          label="Edit location"
          data-testid="edit-location-button"
          class="-my-2 shrink-0 sm:my-0"
          @click="locationEditor.open()"
        >
          <PencilIcon class="size-4" />
        </IconButton>
      </div>

      <!-- Time zone -->
      <div v-if="timezoneEditor.isOpen" class="mt-4">
        <TimezoneSelect
          id="event-edit-timezone"
          ref="timezoneInput"
          v-model="timezoneEditor.draft.timezone"
          label="Time zone"
          auto-label="Automatic"
          :effective-zone="editEffectiveTimezone"
          :disabled="timezoneEditor.saving"
        />
        <div class="mt-2 flex items-center gap-2">
          <AppButton
            size="sm"
            :loading="timezoneEditor.saving"
            @click="timezoneEditor.save()"
          >
            Save
          </AppButton>
          <TextButton
            variant="secondary"
            :disabled="timezoneEditor.saving"
            @click="timezoneEditor.cancel()"
          >
            Cancel
          </TextButton>
        </div>
        <EditorError :message="timezoneEditor.error" />
      </div>
      <div v-else class="group mt-4 flex items-center gap-0.5">
        <div class="text-ink-muted flex items-center gap-2">
          <GlobeAltIcon
            class="size-5 shrink-0 text-amber-600 dark:text-amber-400"
          />
          <span>{{ event.timezone }}</span>
        </div>
        <IconButton
          v-if="canEdit"
          hover-reveal
          label="Edit time zone"
          data-testid="edit-timezone-button"
          class="-my-2 shrink-0 sm:my-0"
          @click="timezoneEditor.open()"
        >
          <PencilIcon class="size-4" />
        </IconButton>
      </div>

      <TextButton
        v-if="eventHasDates(event)"
        class="mt-4"
        @click="handleDownloadIcs"
      >
        <ArrowDownTrayIcon class="size-5" />
        Add to calendar
      </TextButton>
    </div>

    <!-- Map -->
    <div
      v-if="event.latitude != null && event.longitude != null"
      class="mt-6 lg:mt-0 lg:w-1/2 lg:shrink-0"
    >
      <div class="lg:sticky lg:top-4">
        <a
          :href="mapsUrl!"
          target="_blank"
          rel="noopener noreferrer"
          class="block"
        >
          <StaticMap
            :latitude="event.latitude"
            :longitude="event.longitude"
            class="h-48 rounded-xl shadow-sm transition-shadow hover:shadow-md sm:h-60 lg:h-72"
          />
        </a>
      </div>
    </div>
  </div>

  <!-- Delete (owner only, below the two-column layout) -->
  <div v-if="event && canEdit" class="border-line mt-12 border-t pt-6">
    <TextButton variant="danger" @click="showDeleteConfirm = true">
      <TrashIcon class="size-4" />
      Delete event
    </TextButton>
  </div>

  <template v-if="event">
    <BaseModal
      :open="datesBlockedOpen"
      title="Can't change dates"
      @close="datesBlockedOpen = false"
    >
      <p class="text-ink-muted">
        This event has expenses that are tied to the current date range.
        Changing the dates could make those expenses fall outside the event
        period.
      </p>
      <div class="mt-6 flex justify-end">
        <AppButton variant="secondary" @click="datesBlockedOpen = false">
          Got it
        </AppButton>
      </div>
    </BaseModal>

    <BaseModal
      :open="showRsvpWarning"
      title="Reset RSVPs?"
      size="sm"
      :prevent-close="datesEditor.saving"
      @close="showRsvpWarning = false"
    >
      <p class="text-ink-muted text-sm">
        {{ answeredCount }}
        {{ answeredCount === 1 ? 'person has' : 'people have' }} already
        responded. Changing the dates keeps everyone on the list but clears
        their day picks, so they can re-confirm for the new dates.
      </p>
      <div class="mt-6 flex justify-end gap-3">
        <TextButton
          variant="secondary"
          :disabled="datesEditor.saving"
          @click="showRsvpWarning = false"
        >
          Cancel
        </TextButton>
        <AppButton
          :loading="datesEditor.saving"
          @click="saveDatesAndResetAnswers"
        >
          Change dates &amp; reset responses
        </AppButton>
      </div>
    </BaseModal>

    <BaseModal
      :open="showDeleteConfirm"
      title="Delete event"
      size="sm"
      @close="showDeleteConfirm = false"
    >
      <template v-if="!canDelete">
        <p class="text-ink-muted text-sm">
          This event has expenses or settlements. Settle up and delete expenses
          before deleting the event.
        </p>
        <div class="mt-6 flex justify-end">
          <AppButton variant="secondary" @click="showDeleteConfirm = false">
            Got it
          </AppButton>
        </div>
      </template>

      <template v-else>
        <p class="text-ink-muted text-sm">
          Permanently delete
          <strong class="text-ink">{{ event?.name }}</strong>? This can't be
          undone.
        </p>
        <p v-if="deleteSummary.length > 0" class="text-ink-muted mt-2 text-sm">
          This will also delete {{ deleteSummary.join(', ') }}.
        </p>
        <div class="mt-6 flex justify-end gap-3">
          <TextButton variant="secondary" @click="showDeleteConfirm = false">
            Cancel
          </TextButton>
          <AppButton
            variant="danger"
            :loading="deleting"
            @click="handleDeleteEvent"
          >
            Delete event
          </AppButton>
        </div>
      </template>
    </BaseModal>
  </template>
</template>
