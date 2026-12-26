<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { XMarkIcon } from '@heroicons/vue/16/solid'
import TextButton from '@/components/common/TextButton.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormSelect from '@/components/form/FormSelect.vue'
import { alertChoices, alertHint, alertLabel } from './taskAlert'
import {
  choiceFor,
  customFrom,
  customRule,
  followDate,
  presetRule,
  repeatChoices,
  sameRule,
  seriesDay,
  WEEKDAYS,
  type CustomRepeat,
  type RepeatChoice,
} from './taskRepeat'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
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

// Only what was changed here, so a change made elsewhere to the rest stays
export interface DueChanges {
  // JSCalendar's Task fields; a null due removes it
  due?: string | null
  showWithoutTime?: boolean
  // The user's own reminder, an offset from the due date; null for none
  alertOffset?: string | null
  // JSCalendar recurrenceRules; null when it doesn't repeat. With repeatFrom.
  recurrenceRules?: RecurrenceRule[] | null
  repeatFrom?: RepeatFrom
}

// Whether the device stored them. What it couldn't is still only here.
export interface StoredParts {
  schedule: boolean
  reminder: boolean
}

// The parts of the schedule that save on their own
type Part = 'due' | 'remind' | 'repeat'

const props = defineProps<{
  item: PoolTaskItem
  alertOffset: string | null
  save: (changes: DueChanges, seen: PoolTaskItem) => Promise<StoredParts>
}>()

const emit = defineEmits<{
  // Edited back to what the task has, so there is nothing to save
  unchanged: []
}>()

const notifications = useNotificationsStore()

const NO_REMINDER = ''
// Long enough to finish typing a time or a number before it saves
const SAVE_DELAY_MS = 600

const date = ref('')
const time = ref('')
const remind = ref(NO_REMINDER)
const repeat = ref<RepeatChoice>('never')
const custom = ref<CustomRepeat>(customFrom(null, null, todayDate()))

const fields = ref<HTMLElement | null>(null)
// Looked up each time: the time field goes and comes back with the date
function fieldOfType(type: 'date' | 'time'): HTMLInputElement | null {
  return (
    fields.value?.querySelector<HTMLInputElement>(`input[type="${type}"]`) ??
    null
  )
}
let saveTimer: ReturnType<typeof setTimeout> | undefined
// Edited here and not saved yet
const edited = new Set<Part>()

// The task as shown here: a change made elsewhere to a part being edited
// is left out
const seen = shallowRef(props.item)

// The parts not being edited show the task as it is. A repeat reads
// against the date, so a date being edited keeps the repeat too.
function fromTask(): void {
  if (!edited.has('due')) {
    seen.value = {
      ...seen.value,
      due: props.item.due,
      showWithoutTime: props.item.showWithoutTime,
    }
    date.value = props.item.due?.slice(0, 10) ?? ''
    if (props.item.due && !props.item.showWithoutTime) {
      time.value = props.item.due.slice(11, 16)
    } else {
      time.value = ''
    }
  }
  if (!edited.has('remind')) {
    remind.value = props.alertOffset ?? NO_REMINDER
  }
  if (!edited.has('due') && !edited.has('repeat')) {
    seen.value = {
      ...seen.value,
      recurrenceRules: props.item.recurrenceRules,
      repeatFrom: props.item.repeatFrom,
    }
    repeat.value = choiceFor(
      props.item.recurrenceRules,
      props.item.repeatFrom,
      date.value || todayDate()
    )
    custom.value = customFrom(
      props.item.recurrenceRules,
      props.item.repeatFrom,
      date.value || todayDate()
    )
  }
}

fromTask()

// Each change saves once you pause, like the note
function edit(part: Part): void {
  edited.add(part)
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveEdited, SAVE_DELAY_MS)
}

// A change made elsewhere shows at once
watch(
  () => [
    props.item.due,
    props.item.showWithoutTime,
    props.item.recurrenceRules,
    props.item.repeatFrom,
    props.alertOffset,
  ],
  fromTask,
  { deep: true }
)

// Leaving saves what's whole, and says what it couldn't
onBeforeUnmount(() => {
  if (edited.size > 0) {
    saveEdited()
  }
  if (edited.has('due')) {
    notifications.showError('Your date wasn’t saved: it wasn’t finished.')
  } else if (edited.has('repeat')) {
    notifications.showError(
      'Your repeat wasn’t saved: “Every” takes a number from 1 to 99.'
    )
  }
})

function focus(): void {
  fieldOfType('date')?.focus()
}

// A reminder is an offset from the due date: from its time, or, without
// one, a time of day. One set before stays on offer, described as it is.
const remindOptions = computed(() => {
  const withoutTime = !time.value
  const options = alertChoices(withoutTime, locale.value).map((choice) => ({
    value: choice.offset,
    label: choice.label,
  }))
  const offered = options.some((option) => option.value === remind.value)
  if (remind.value !== NO_REMINDER && !offered) {
    options.push({
      value: remind.value,
      label: alertLabel(remind.value, withoutTime, locale.value),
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
  seriesDay(seen.value.recurrenceRules, date.value || todayDate())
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
    edit('due')
  },
})

const timeField = computed({
  get: () => time.value,
  set: (value: string) => {
    time.value = value
    edit('due')
  },
})

const remindField = computed({
  get: () => remind.value,
  set: (value: string) => {
    remind.value = value
    edit('remind')
  },
})

// A done task is history; only the next one reminds and repeats
const done = computed(() => !!props.item.completedAt)
const repeatDisabled = computed(() => !date.value || done.value)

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
  edit('repeat')
}

const interval = computed({
  get: () => String(custom.value.interval),
  set: (value: string) => {
    custom.value.interval = Number(value)
    edit('repeat')
  },
})

const frequency = computed({
  get: () => custom.value.frequency,
  set: (value: string) => {
    custom.value.frequency = value as CustomRepeat['frequency']
    edit('repeat')
  },
})

const countFrom = computed({
  get: () => custom.value.repeatFrom,
  set: (value: string) => {
    custom.value.repeatFrom = value as RepeatFrom
    edit('repeat')
  },
})

const repeatChoice = computed({
  get: () => repeat.value,
  set: (value: string) => {
    repeat.value = value as RepeatChoice
    edit('repeat')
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

// A date input reports a year as it's typed: 0002 before 2026
function wholeDate(value: string): boolean {
  const year = Number(value.slice(0, 4))
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && year >= 1900 && year <= 2999
}

// Halfway through typing, a date or time input reports no value at all
function typing(input: HTMLInputElement | undefined | null): boolean {
  return input?.validity.badInput ?? false
}

function dueUnfinished(): boolean {
  if (edited.has('due')) {
    const partDate = date.value !== '' && !wholeDate(date.value)
    return (
      typing(fieldOfType('date')) || typing(fieldOfType('time')) || partDate
    )
  } else {
    return false
  }
}

// The server takes an interval from 1 to 99
function repeatUnfinished(): boolean {
  const { interval } = custom.value
  const whole = Number.isInteger(interval) && interval >= 1 && interval <= 99
  return repeat.value === 'custom' && !whole
}

// The edited parts that are whole; the rest waits for the next edit
function saveEdited(): void {
  clearTimeout(saveTimer)
  saveTimer = undefined
  if (dueUnfinished()) {
    // Not yet
  } else if (edited.has('due') && date.value === '') {
    clearDate()
  } else {
    const changes = editedChanges()
    const scheduleEdited = edited.has('due') || edited.has('repeat')
    const parts = [...edited]
    edited.clear()
    if (repeatUnfinished()) {
      edited.add('repeat')
    }
    const { due, recurrenceRules, alertOffset } = changes
    if (due !== undefined || recurrenceRules !== undefined) {
      void saveSchedule(changes, parts)
    } else {
      if (alertOffset !== undefined) {
        void saveReminder(alertOffset)
      }
      if (scheduleEdited && date.value === '') {
        notifications.showError(
          'Your repeat wasn’t saved: the date was removed.'
        )
      }
      // Put back to what it was, so it shows what became of it elsewhere
      if (scheduleEdited) {
        fromTask()
        emit('unchanged')
      }
    }
  }
}

async function saveSchedule(changes: DueChanges, parts: Part[]): Promise<void> {
  const before = seen.value
  // The task may not show it yet when the next edit starts
  seen.value = { ...before, ...changes }
  const stored = await props.save(changes, before)
  if (!stored.schedule) {
    seen.value = before
    parts.forEach((part) => edited.add(part))
  } else if (!stored.reminder) {
    keepReminder(changes.alertOffset!)
  }
}

async function saveReminder(alertOffset: string | null): Promise<void> {
  const stored = await props.save({ alertOffset }, seen.value)
  if (!stored.reminder) {
    keepReminder(alertOffset)
  }
}

// The date it was saved with may have shown the old one again
function keepReminder(alertOffset: string | null): void {
  if (!edited.has('remind')) {
    edited.add('remind')
    remind.value = alertOffset ?? NO_REMINDER
  }
}

function editedChanges(): DueChanges {
  const changes: DueChanges = {}
  const due = `${date.value}T${time.value || '00:00'}:00`
  const showWithoutTime = !time.value
  const dueChanged =
    edited.has('due') &&
    (due !== seen.value.due || showWithoutTime !== seen.value.showWithoutTime)
  const repeatChanged = repeatChangedHere()
  // Removed elsewhere, the date took the repeat with it: they go back together
  const restore =
    !props.item.due && !!seen.value.due && (dueChanged || repeatChanged)
  if (dueChanged || restore) {
    changes.due = due
    changes.showWithoutTime = showWithoutTime
  }
  if (repeatChanged || (restore && !repeatUnfinished())) {
    Object.assign(changes, chosenRepeat(date.value))
  }
  if (edited.has('remind')) {
    changes.alertOffset = chosenOffset.value
  }
  return changes
}

// A preset repeat reads against the date, so a moved date takes it along,
// unless someone else has set another meanwhile
function repeatChangedHere(): boolean {
  if (date.value === '' || repeatUnfinished()) {
    return false
  } else if (edited.has('repeat')) {
    return !sameRepeat(chosenRepeat(date.value), seen.value)
  } else if (edited.has('due')) {
    return (
      !sameRepeat(chosenRepeat(date.value), seen.value) &&
      sameRepeat(props.item, seen.value)
    )
  } else {
    return false
  }
}

type Repeat = Pick<PoolTaskItem, 'recurrenceRules' | 'repeatFrom'>

function sameRepeat(a: Repeat, b: Repeat): boolean {
  const sameRules = sameRule(a.recurrenceRules?.[0], b.recurrenceRules?.[0])
  if (a.recurrenceRules === null) {
    return sameRules
  } else {
    return sameRules && a.repeatFrom === b.repeatFrom
  }
}

// Without a due date there's nothing for a reminder or a repeat to be
// relative to: the server drops the repeat with the date
function clearDate(): void {
  clearTimeout(saveTimer)
  saveTimer = undefined
  edited.clear()
  if (seen.value.due === null) {
    // Only typed here, never saved
    fromTask()
  } else {
    date.value = ''
    time.value = ''
    remind.value = NO_REMINDER
    repeat.value = 'never'
    void sendClearedDate()
  }
  // The button goes with the date, so the cursor goes back to the date
  void nextTick(focus)
}

async function sendClearedDate(): Promise<void> {
  const before = seen.value
  const changes = { due: null, showWithoutTime: false }
  seen.value = {
    ...before,
    ...changes,
    recurrenceRules: null,
    repeatFrom: null,
  }
  const stored = await props.save({ ...changes, alertOffset: null }, before)
  if (!stored.schedule) {
    // With the date back, there is a button to try again
    seen.value = before
    fromTask()
  }
}
</script>

<template>
  <div ref="fields" data-testid="task-schedule-form" class="space-y-4">
    <!-- The fields put their classes on the control, so the wrappers size
         them in the row -->
    <div class="grid grid-cols-2 gap-3">
      <FormInput
        :id="`${idPrefix}-date`"
        v-model="dateField"
        label="Date"
        type="date"
        min="1900-01-01"
        max="2999-12-31"
      />
      <FormInput
        v-if="date"
        :id="`${idPrefix}-time`"
        v-model="timeField"
        label="Time"
        type="time"
        :aria-describedby="time ? undefined : `${idPrefix}-time-hint`"
      />
    </div>
    <!-- Right by the date it clears, with a 44px tap area -->
    <TextButton
      v-if="date"
      variant="secondary"
      class="-mt-3 inline-flex min-h-11 items-center gap-1"
      @click="clearDate"
      ><XMarkIcon class="size-4" aria-hidden="true" />Clear date</TextButton
    >
    <template v-if="date">
      <p
        v-if="!time"
        :id="`${idPrefix}-time-hint`"
        class="text-ink-muted -mt-2 text-sm text-pretty"
      >
        The time is optional: without one, it’s any time that day.
      </p>
      <div>
        <FormSelect
          :id="`${idPrefix}-remind`"
          v-model="remindField"
          label="Remind me"
          :options="remindOptions"
          :disabled="done"
          :aria-describedby="`${idPrefix}-remind-who ${idPrefix}-remind-hint`"
        />
        <!-- The one part of a shared task that isn't shared -->
        <p
          :id="`${idPrefix}-remind-who`"
          class="text-ink-muted mt-1 text-sm text-pretty"
        >
          Only you get this reminder.
        </p>
        <!-- Always there: a live region announces changes only once it exists -->
        <p
          :id="`${idPrefix}-remind-hint`"
          data-testid="remind-hint"
          aria-live="polite"
          class="text-ink-muted text-sm text-pretty"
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
      <p v-if="done" class="text-ink-muted -mt-2 text-sm text-pretty">
        A done task doesn’t remind or repeat: only the next one does.
      </p>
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
    </template>
  </div>
</template>
