<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import TextButton from '@/components/common/TextButton.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormActions from '@/components/form/FormActions.vue'
import FormSelect from '@/components/form/FormSelect.vue'
import { alertChoices, alertHint, alertLabel } from './taskAlert'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { useLocale } from '@/composables/useLocale'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import { deviceTimezone } from '@/utils/timezone'
import type { PoolTaskItem } from '@/types/pool'

export interface DueChanges {
  // JSCalendar's Task fields; a null due removes it
  due: string | null
  showWithoutTime: boolean
  // The user's own reminder, an offset from the due date; null for none
  alertOffset: string | null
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
      timeZone: workspaceStore.currentWorkspace?.timezone ?? deviceTimezone(),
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

function save(): void {
  if (time.value) {
    emit('save', {
      due: `${date.value}T${time.value}:00`,
      showWithoutTime: false,
      alertOffset: chosenOffset.value,
    })
  } else {
    emit('save', {
      due: `${date.value}T00:00:00`,
      showWithoutTime: true,
      alertOffset: chosenOffset.value,
    })
  }
}

// Without a due date there's nothing for a reminder to be relative to
function remove(): void {
  emit('save', { due: null, showWithoutTime: false, alertOffset: null })
}
</script>

<template>
  <BaseModal :open="open" title="Due date" size="sm" @close="emit('close')">
    <form class="space-y-4" @submit.prevent="save">
      <FormInput
        :id="`${idPrefix}-date`"
        v-model="date"
        label="Date"
        type="date"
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
