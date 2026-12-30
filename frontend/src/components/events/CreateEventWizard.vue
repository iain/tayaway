<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  UsersIcon,
} from '@heroicons/vue/24/outline'
import AlertBox from '@/components/common/AlertBox.vue'
import NewEventWorkspaceNotice from '@/components/events/NewEventWorkspaceNotice.vue'
import BaseModal from '@/components/common/BaseModal.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormTextarea from '@/components/form/FormTextarea.vue'
import LocationInput from '@/components/form/LocationInput.vue'
import TimezoneSelect from '@/components/form/TimezoneSelect.vue'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import { TEXT_LIMITS } from '@/constants/limits'
import IconButton from '@/components/common/IconButton.vue'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import {
  useEventsStore,
  useDatePollsStore,
  useNotificationsStore,
  useWorkspaceStore,
} from '@/stores'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useSubmit } from '@/composables/useSubmit'
import { useCalendar } from '@/composables/useCalendar'
import { datetimeLocalToIso, localIsoDate } from '@/utils/date'
import {
  automaticZoneLabel,
  effectiveEventZone,
  timezoneForCoordinates,
} from '@/utils/geoTimezone'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const router = useRouter()
const eventsStore = useEventsStore()
const datePollsStore = useDatePollsStore()
const workspaceStore = useWorkspaceStore()
const { formatDateDisplay } = useCalendar()

// Wizard step
const step = ref(1)
const form = useSubmit('Failed to create event')

// Step 1: Details
const name = ref('')
const description = ref('')
const locationName = ref('')
const latitude = ref<number | null>(null)
const longitude = ref<number | null>(null)
// "" = derive from location (or fall back to the workspace zone on the server).
const timezone = ref('')

// The zone the event will land in while "auto" is selected — derived from the
// chosen location, else the workspace default — shown as a hint.
const effectiveTimezone = computed(() =>
  effectiveEventZone(
    latitude.value,
    longitude.value,
    workspaceStore.currentWorkspace?.timezone
  )
)

// Step 2: Dates
type DateMode = null | 'known' | 'poll'
const dateMode = ref<DateMode>(null)

// Known dates state
const selectedStart = ref<string | null>(null)
const selectedEnd = ref<string | null>(null)
const hoverDate = ref<string | null>(null)

// Poll state
const pollDeadline = ref<string | null>(null)

// Calendar navigation (shared between both modes)
const today = new Date()
const calYear = ref(today.getFullYear())
const calMonth = ref(today.getMonth())

const rightYear = computed(() =>
  calMonth.value === 11 ? calYear.value + 1 : calYear.value
)
const rightMonth = computed(() => (calMonth.value + 1) % 12)

// Reset on open
watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      form.reset()
      step.value = 1
      name.value = ''
      description.value = ''
      locationName.value = ''
      latitude.value = null
      longitude.value = null
      timezone.value = ''
      dateMode.value = null
      selectedStart.value = null
      selectedEnd.value = null
      hoverDate.value = null
      pollDeadline.value = null
      calYear.value = today.getFullYear()
      calMonth.value = today.getMonth()
    }
  }
)

// Validation
const step1Valid = computed(() => !!name.value.trim())

const canSubmit = computed(() => {
  if (!step1Valid.value) return false
  if (dateMode.value === 'known')
    return !!selectedStart.value && !!selectedEnd.value
  if (dateMode.value === 'poll') return !!pollDeadline.value
  // No dates — just create the event
  return true
})

const todayString = computed(() => localIsoDate())

// Calendar navigation
function navigatePrev(): void {
  if (calMonth.value === 0) {
    calMonth.value = 11
    calYear.value--
  } else {
    calMonth.value--
  }
}

function navigateNext(): void {
  if (calMonth.value === 11) {
    calMonth.value = 0
    calYear.value++
  } else {
    calMonth.value++
  }
}

// Date range selection (known dates)
function handleRangeSelect(dateString: string): void {
  if (!selectedStart.value || selectedEnd.value) {
    selectedStart.value = dateString
    selectedEnd.value = null
  } else {
    let start = selectedStart.value
    let end = dateString
    if (dateString < selectedStart.value) {
      start = dateString
      end = selectedStart.value
    }
    selectedStart.value = start
    selectedEnd.value = end
  }
}

// Single date selection (poll deadline)
function handleDeadlineSelect(dateString: string): void {
  if (dateString < todayString.value) return
  pollDeadline.value = dateString
}

// Selection display text
const dateSelectionText = computed(() => {
  if (dateMode.value === 'known') {
    if (selectedStart.value && selectedEnd.value) {
      return `${formatDateDisplay(selectedStart.value)} — ${formatDateDisplay(selectedEnd.value)}`
    }
    if (selectedStart.value) {
      return `${formatDateDisplay(selectedStart.value)} — pick end date`
    }
    return 'Pick start date'
  }
  if (dateMode.value === 'poll') {
    if (pollDeadline.value) {
      return `Deadline: ${formatDateDisplay(pollDeadline.value)}`
    }
    return 'Pick a voting deadline'
  }
  return ''
})

// Navigation
function goToStep2(): void {
  if (step1Valid.value) step.value = 2
}

function goBack(): void {
  if (dateMode.value) {
    dateMode.value = null
  } else {
    step.value = 1
  }
}

function selectMode(mode: DateMode): void {
  dateMode.value = mode
  // Reset selections when switching modes
  selectedStart.value = null
  selectedEnd.value = null
  hoverDate.value = null
  pollDeadline.value = null
  calYear.value = today.getFullYear()
  calMonth.value = today.getMonth()
}

// Submit
async function createEvent(): Promise<{ path: string; queued: boolean }> {
  const knowsDates = dateMode.value === 'known'
  const wantsPoll = dateMode.value === 'poll'
  const deadline = pollDeadline.value
  const { eventId, workspaceId, queued } = await eventsStore.createEvent({
    name: name.value.trim(),
    description: description.value.trim() || undefined,
    startDate: (knowsDates && selectedStart.value) || undefined,
    endDate: (knowsDates && selectedEnd.value) || undefined,
    locationName: locationName.value || undefined,
    latitude: latitude.value ?? undefined,
    longitude: longitude.value ?? undefined,
    // Explicit override, else the location-derived zone; undefined lets the
    // server fall back to the workspace default.
    timezone:
      timezone.value ||
      timezoneForCoordinates(latitude.value, longitude.value) ||
      undefined,
  })
  let path = `/events/${eventId}`

  // If poll mode, also create the poll. When the event waits to be sent, the
  // poll waits behind it.
  if (wantsPoll && deadline) {
    try {
      await datePollsStore.createPoll(
        eventId,
        datetimeLocalToIso(`${deadline}T23:59`),
        workspaceId
      )
      path = `/events/${eventId}/planning/date-ranges`
    } catch {
      // Event created but poll failed — still navigate to event
    }
  }
  if (queued && useSyncStatusStore().waitingForNetwork) {
    useNotificationsStore().showInfo('Event will be created when back online')
  }
  return { path, queued }
}

async function handleSubmit(): Promise<void> {
  if (canSubmit.value) {
    await form.submit(createEvent, ({ path, queued }, movedWorkspace) => {
      emit('close')
      if (!queued && !movedWorkspace) {
        void router.push(path)
      }
    })
  }
}

const modalTitle = computed(() => {
  if (step.value === 1) return 'New Event'
  if (!dateMode.value) return 'When is it?'
  if (dateMode.value === 'known') return 'Pick your dates'
  return 'Set voting deadline'
})

const submitLabel = computed(() => {
  if (dateMode.value === 'poll') return 'Create Event & Open Poll'
  return 'Create Event'
})
</script>

<template>
  <BaseModal
    :open="open"
    :title="modalTitle"
    size="2xl"
    :prevent-close="form.saving"
    @close="emit('close')"
  >
    <template v-if="open">
      <NewEventWorkspaceNotice :saving="form.saving" class="mb-4" />
      <AlertBox v-if="form.error" class="mb-4">{{ form.error }}</AlertBox>
    </template>

    <!-- Step 1: Details -->
    <div v-if="step === 1">
      <form class="space-y-4" @submit.prevent="goToStep2">
        <FormInput
          id="event-name"
          v-model="name"
          label="Name"
          placeholder="e.g. Summer trip to Portugal"
          autocomplete="off"
          autofocus
          required
          :maxlength="TEXT_LIMITS.name"
          :disabled="form.saving"
        />
        <FormTextarea
          id="event-description"
          v-model="description"
          label="Description (optional)"
          placeholder="What's the plan?"
          :rows="2"
          :maxlength="TEXT_LIMITS.longText"
          show-count
          :disabled="form.saving"
        />
        <LocationInput
          v-model="locationName"
          v-model:latitude="latitude"
          v-model:longitude="longitude"
          label="Location (optional)"
          :maxlength="TEXT_LIMITS.name"
          :disabled="form.saving"
        />
        <TimezoneSelect
          id="event-timezone"
          v-model="timezone"
          label="Time zone"
          :auto-label="automaticZoneLabel(latitude, longitude)"
          :effective-zone="effectiveTimezone"
          :disabled="form.saving"
        />

        <div class="flex items-center justify-end gap-3 pt-2">
          <TextButton variant="secondary" @click="emit('close')">
            Cancel
          </TextButton>
          <AppButton type="submit" :disabled="!step1Valid"> Next </AppButton>
        </div>
      </form>
    </div>

    <!-- Step 2: Date choice -->
    <div v-else-if="step === 2 && !dateMode">
      <p class="text-ink-muted mb-5 text-sm">
        Do you already know the dates, or should members vote?
      </p>

      <div
        class="grid grid-cols-1 gap-3 sm:grid-cols-2"
        :class="{ 'opacity-50': form.saving }"
        :inert="form.saving"
      >
        <button
          type="button"
          class="border-line focus-visible:outline-focus cursor-pointer rounded-lg border p-4 text-left transition-colors hover:border-amber-300 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-offset-2 dark:hover:border-amber-700 dark:hover:bg-amber-900/10"
          @click="selectMode('known')"
        >
          <CalendarDaysIcon
            class="mb-2 size-6 text-amber-600 dark:text-amber-400"
          />
          <p class="text-ink text-sm font-semibold">I know the dates</p>
          <p class="text-ink-muted mt-0.5 text-xs">
            Set start and end dates now
          </p>
        </button>
        <button
          type="button"
          class="border-line focus-visible:outline-focus cursor-pointer rounded-lg border p-4 text-left transition-colors hover:border-amber-300 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-offset-2 dark:hover:border-amber-700 dark:hover:bg-amber-900/10"
          @click="selectMode('poll')"
        >
          <UsersIcon class="mb-2 size-6 text-amber-600 dark:text-amber-400" />
          <p class="text-ink text-sm font-semibold">Let members vote</p>
          <p class="text-ink-muted mt-0.5 text-xs">
            Open a date poll with a deadline
          </p>
        </button>
      </div>

      <div class="mt-6 flex items-center justify-between">
        <TextButton variant="secondary" :disabled="form.saving" @click="goBack">
          Back
        </TextButton>
        <AppButton
          variant="secondary"
          :loading="form.saving"
          @click="handleSubmit"
        >
          Skip — no dates yet
        </AppButton>
      </div>
    </div>

    <!-- Step 2b: Known dates — calendar range picker -->
    <div v-else-if="step === 2 && dateMode === 'known'">
      <div class="text-ink-muted mb-4 text-sm">
        {{ dateSelectionText }}
      </div>

      <div class="mb-4 flex items-center justify-between">
        <IconButton label="Previous month" @click="navigatePrev">
          <ChevronLeftIcon class="size-5" />
        </IconButton>
        <IconButton label="Next month" @click="navigateNext">
          <ChevronRightIcon class="size-5" />
        </IconButton>
      </div>

      <div
        class="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-8"
        :class="{ 'opacity-50': form.saving }"
        :inert="form.saving"
      >
        <CalendarMonth
          :year="calYear"
          :month="calMonth"
          :selected-start="selectedStart"
          :selected-end="selectedEnd"
          :hover-date="hoverDate"
          @select="handleRangeSelect"
          @hover="hoverDate = $event"
        />
        <CalendarMonth
          :year="rightYear"
          :month="rightMonth"
          :selected-start="selectedStart"
          :selected-end="selectedEnd"
          :hover-date="hoverDate"
          @select="handleRangeSelect"
          @hover="hoverDate = $event"
        />
      </div>

      <div class="mt-6 flex items-center justify-between">
        <TextButton variant="secondary" :disabled="form.saving" @click="goBack">
          Back
        </TextButton>
        <AppButton
          :disabled="!canSubmit"
          :loading="form.saving"
          @click="handleSubmit"
        >
          {{ submitLabel }}
        </AppButton>
      </div>
    </div>

    <!-- Step 2c: Poll — single date picker for deadline -->
    <div v-else-if="step === 2 && dateMode === 'poll'">
      <div class="text-ink-muted mb-4 text-sm">
        {{ dateSelectionText }}
      </div>

      <div class="mb-4 flex items-center justify-between">
        <IconButton label="Previous month" @click="navigatePrev">
          <ChevronLeftIcon class="size-5" />
        </IconButton>
        <IconButton label="Next month" @click="navigateNext">
          <ChevronRightIcon class="size-5" />
        </IconButton>
      </div>

      <div
        class="mx-auto max-w-xs"
        :class="{ 'opacity-50': form.saving }"
        :inert="form.saving"
      >
        <CalendarMonth
          :year="calYear"
          :month="calMonth"
          :selected-start="pollDeadline"
          :selected-end="pollDeadline"
          :hover-date="null"
          :min-date="todayString"
          @select="handleDeadlineSelect"
        />
      </div>

      <div class="mt-6 flex items-center justify-between">
        <TextButton variant="secondary" :disabled="form.saving" @click="goBack">
          Back
        </TextButton>
        <AppButton
          :disabled="!canSubmit"
          :loading="form.saving"
          @click="handleSubmit"
        >
          {{ submitLabel }}
        </AppButton>
      </div>
    </div>
  </BaseModal>
</template>
