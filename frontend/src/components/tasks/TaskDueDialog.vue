<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import TextButton from '@/components/common/TextButton.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormActions from '@/components/form/FormActions.vue'
import FormSelect from '@/components/form/FormSelect.vue'
import { alertChoices, alertHint, alertLabel } from './taskAlert'
import {
  choiceFor,
  customFrom,
  customRule,
  followDate,
  presetRule,
  repeatChoices,
  seriesDay,
  WEEKDAYS,
  type CustomRepeat,
  type RepeatChoice,
} from './taskRepeat'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { useLocale } from '@/composables/useLocale'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import { deviceTimezone } from '@/utils/timezone'
import { DateTime } from 'luxon'
import type {
  PoolTaskItem,
  RecurrenceRule,
  RepeatFrom,
  Weekday,
} from '@/types/pool'

export interface DueChanges {
  // JSCalendar's Task fields; a null due removes it
  due: string | null
  showWithoutTime: boolean
  // The user's own reminder, an offset from the due date; null for none
  alertOffset: string | null
  // JSCalendar recurrenceRules; null when it doesn't repeat
  recurrenceRules: RecurrenceRule[] | null
  repeatFrom: RepeatFrom
}

const props = defineProps<{
  open: boolean
  item: PoolTaskItem
  alertOffset: string | null
}>()

const emit = defineEmits<{
  close: []
  save: [changes: DueChanges]
}>()

const NO_REMINDER = ''

const date = ref('')
const time = ref('')
const remind = ref(NO_REMINDER)
const repeat = ref<RepeatChoice>('never')
const custom = ref<CustomRepeat>(customFrom(null, null, todayDate()))

// Start from the task's own due date each time the dialog opens
watch(
  () => props.open,
  (open) => {
    if (open) {
      date.value = props.item.due?.slice(0, 10) ?? ''
      if (props.item.due && !props.item.showWithoutTime) {
        time.value = props.item.due.slice(11, 16)
      } else {
        time.value = ''
      }
      remind.value = props.alertOffset ?? NO_REMINDER
      const dueDate = date.value || todayDate()
      const { recurrenceRules, repeatFrom } = props.item
      repeat.value = choiceFor(recurrenceRules, repeatFrom, dueDate)
      custom.value = customFrom(recurrenceRules, repeatFrom, dueDate)
    }
  },
  { immediate: true }
)

// A reminder is an offset from the due date: from its time, or, without
// one, a time of day. One set before stays on offer, described as it is.
const remindOptions = computed(() => {
  const withoutTime = !time.value
  const options = alertChoices(withoutTime).map((choice) => ({
    value: choice.offset,
    label: choice.label,
  }))
  const offered = options.some((option) => option.value === remind.value)
  if (remind.value !== NO_REMINDER && !offered) {
    options.push({
      value: remind.value,
      label: alertLabel(remind.value, withoutTime),
    })
  }
  return [{ value: NO_REMINDER, label: 'No reminder' }, ...options]
})

const workspaceStore = useWorkspaceStore()
const authStore = useAuthStore()
const { locale } = useLocale()
const { now } = useMinuteTicker()

// When the chosen reminder goes off, for the date and time as entered now
const remindHint = computed(() => {
  if (chosenOffset.value && date.value) {
    const task = {
      due: `${date.value}T${time.value || '00:00'}:00`,
      showWithoutTime: !time.value,
    }
    return alertHint(task, chosenOffset.value, {
      timeZone: timeZone.value,
      viewerZone: authStore.user?.timezone ?? deviceTimezone(),
      now: now.value,
      locale: locale.value,
    })
  } else {
    return null
  }
})

const chosenOffset = computed(() => {
  if (remind.value === NO_REMINDER) {
    return null
  } else {
    return remind.value
  }
})

const idPrefix = computed(() => `task-due-${props.item.id}`)

const timeZone = computed(
  () => workspaceStore.currentWorkspace?.timezone ?? deviceTimezone()
)

// Without a date yet, the presets read as if from today
function todayDate(): string {
  const zone =
    useWorkspaceStore().currentWorkspace?.timezone ?? deviceTimezone()
  return DateTime.now().setZone(zone).toISODate()!
}

// The day the presets read: the series' own when the date is where it fell
// back to (the 31st on 28 February), otherwise the date's, so a moved date
// takes the series with it
const repeatDay = computed(() =>
  seriesDay(props.item.recurrenceRules, date.value || todayDate())
)

const repeatOptions = computed(() =>
  repeatChoices(date.value || todayDate(), locale.value, repeatDay.value)
)

// A custom repeat's weekday moves with the date, as the presets' do
const dateField = computed({
  get: () => date.value,
  set: (value: string) => {
    if (date.value && value) {
      custom.value = followDate(custom.value, date.value, value)
    }
    date.value = value
  },
})

// A done task is history; only the next one repeats
const repeatDisabled = computed(() => !date.value || !!props.item.completedAt)

const UNIT_OPTIONS = [
  { value: 'daily', label: 'days' },
  { value: 'weekly', label: 'weeks' },
  { value: 'monthly', label: 'months' },
  { value: 'yearly', label: 'years' },
]

const COUNT_FROM_OPTIONS = [
  { value: 'due', label: 'The due date' },
  { value: 'completion', label: 'When it’s done' },
]

// Mo, Tu, … in the user's language, Monday first as in the rule
const weekdayToggles = computed(() => {
  const monday = DateTime.utc(2027, 1, 4).setLocale(locale.value)
  return WEEKDAYS.map((day, index) => {
    const date = monday.plus({ days: index })
    return { day, short: date.toFormat('ccc'), long: date.toFormat('cccc') }
  })
})

// Weeks from the due date name their days; from completion they can't
const showWeekdays = computed(
  () => custom.value.frequency === 'weekly' && custom.value.repeatFrom === 'due'
)

function toggleWeekday(day: Weekday): void {
  const days = custom.value.weekdays
  if (days.includes(day)) {
    custom.value.weekdays = days.filter((other) => other !== day)
  } else {
    custom.value.weekdays = [...days, day]
  }
}

const interval = computed({
  get: () => String(custom.value.interval),
  set: (value: string) => {
    custom.value.interval = Number(value)
  },
})

const frequency = computed({
  get: () => custom.value.frequency,
  set: (value: string) => {
    custom.value.frequency = value as CustomRepeat['frequency']
  },
})

const countFrom = computed({
  get: () => custom.value.repeatFrom,
  set: (value: string) => {
    custom.value.repeatFrom = value as RepeatFrom
  },
})

const repeatChoice = computed({
  get: () => repeat.value,
  set: (value: string) => {
    repeat.value = value as RepeatChoice
  },
})

function chosenRepeat(dueDate: string): {
  recurrenceRules: RecurrenceRule[] | null
  repeatFrom: RepeatFrom
} {
  if (repeat.value === 'custom') {
    return {
      recurrenceRules: [customRule(custom.value, dueDate, repeatDay.value)],
      repeatFrom: custom.value.repeatFrom,
    }
  } else {
    const rule = presetRule(repeat.value, dueDate, repeatDay.value)
    return { recurrenceRules: rule && [rule], repeatFrom: 'due' }
  }
}

function save(): void {
  const repeatChanges = chosenRepeat(date.value)
  if (time.value) {
    emit('save', {
      due: `${date.value}T${time.value}:00`,
      showWithoutTime: false,
      alertOffset: chosenOffset.value,
      ...repeatChanges,
    })
  } else {
    emit('save', {
      due: `${date.value}T00:00:00`,
      showWithoutTime: true,
      alertOffset: chosenOffset.value,
      ...repeatChanges,
    })
  }
}

// Without a due date there's nothing for a reminder or a repeat to be
// relative to
function remove(): void {
  emit('save', {
    due: null,
    showWithoutTime: false,
    alertOffset: null,
    recurrenceRules: null,
    repeatFrom: 'due',
  })
}
</script>

<template>
  <BaseModal :open="open" title="Schedule" size="sm" @close="emit('close')">
    <form class="space-y-4" @submit.prevent="save">
      <FormInput
        :id="`${idPrefix}-date`"
        v-model="dateField"
        label="Date"
        type="date"
        min="1900-01-01"
        max="2999-12-31"
        required
      />
      <div>
        <FormInput
          :id="`${idPrefix}-time`"
          v-model="time"
          label="Time"
          type="time"
          :aria-describedby="`${idPrefix}-time-hint`"
        />
        <p :id="`${idPrefix}-time-hint`" class="text-ink-muted mt-1 text-sm">
          Optional. Leave it empty for any time that day.
        </p>
      </div>
      <div>
        <FormSelect
          :id="`${idPrefix}-remind`"
          v-model="remind"
          label="Remind me"
          :options="remindOptions"
          :disabled="!date"
          :aria-describedby="`${idPrefix}-remind-hint`"
        />
        <!-- Always there: a live region announces changes only once it exists -->
        <p
          :id="`${idPrefix}-remind-hint`"
          data-testid="remind-hint"
          aria-live="polite"
          class="text-ink-muted text-sm"
          :class="{ 'mt-1': remindHint }"
        >
          {{ remindHint }}
        </p>
      </div>
      <FormSelect
        :id="`${idPrefix}-repeat`"
        v-model="repeatChoice"
        label="Repeat"
        :options="repeatOptions"
        :disabled="repeatDisabled"
      />
      <fieldset
        v-if="repeat === 'custom'"
        class="border-line-faint space-y-4 rounded-lg border p-3"
      >
        <legend class="sr-only">Custom repeat</legend>
        <div class="flex gap-3">
          <!-- The fields put their classes on the control, so the wrappers
               size them in the row -->
          <div class="w-20">
            <FormInput
              :id="`${idPrefix}-interval`"
              v-model="interval"
              label="Every"
              type="number"
              min="1"
              max="99"
              required
            />
          </div>
          <div class="flex-1">
            <FormSelect
              :id="`${idPrefix}-unit`"
              v-model="frequency"
              label="Unit"
              :options="UNIT_OPTIONS"
            />
          </div>
        </div>
        <FormSelect
          :id="`${idPrefix}-count-from`"
          v-model="countFrom"
          label="Count from"
          :options="COUNT_FROM_OPTIONS"
        />
        <div v-if="showWeekdays">
          <p :id="`${idPrefix}-on`" class="text-label text-ink">On</p>
          <div
            role="group"
            :aria-labelledby="`${idPrefix}-on`"
            class="mt-2 grid grid-cols-7 gap-1"
          >
            <button
              v-for="toggle in weekdayToggles"
              :key="toggle.day"
              type="button"
              :aria-label="toggle.long"
              :aria-pressed="custom.weekdays.includes(toggle.day)"
              data-testid="weekday-toggle"
              class="min-h-[44px] min-w-0 cursor-pointer rounded-lg text-sm font-medium outline-1 -outline-offset-1"
              :class="
                custom.weekdays.includes(toggle.day)
                  ? 'bg-primary text-primary-ink outline-transparent'
                  : 'text-ink outline-line hover:bg-surface-sunken'
              "
              @click="toggleWeekday(toggle.day)"
            >
              {{ toggle.short }}
            </button>
          </div>
        </div>
      </fieldset>
      <FormActions
        :disabled="!date"
        submit-testid="save-due-button"
        @cancel="emit('close')"
      >
        <template v-if="item.due" #start>
          <TextButton
            variant="danger"
            aria-label="Remove due date"
            @click="remove"
          >
            Remove
          </TextButton>
        </template>
      </FormActions>
    </form>
  </BaseModal>
</template>
