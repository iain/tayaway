<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import FormActions from '@/components/form/FormActions.vue'
import WizardStepDetails from '@/components/expenses/WizardStepDetails.vue'
import WizardStepDate from '@/components/expenses/WizardStepDate.vue'
import WizardStepPeople from '@/components/expenses/WizardStepPeople.vue'
import {
  useExpensesStore,
  type ExpenseParticipantInput,
} from '@/stores/expenses'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useAuthStore } from '@/stores/auth'
import { localIsoDate } from '@/utils/date'
import { attendanceDates } from '@/utils/event'
import { parseAmount } from '@/utils/format'
import type { PoolEvent, PoolExpense } from '@/types/pool'

const props = defineProps<{
  open: boolean
  event: PoolEvent
  expense?: PoolExpense
}>()

const emit = defineEmits<{
  close: []
}>()

const expensesStore = useExpensesStore()
const pool = useObjectPoolStore()
const authStore = useAuthStore()

// Wizard state
const step = ref(1)

// Steps: Details → Date (if event has dates or editing) → People
const showDateStep = computed(
  () =>
    (props.event.startDate != null && props.event.endDate != null) ||
    props.expense != null
)
const steps = computed(() => {
  const s = ['details']
  if (showDateStep.value) s.push('date')
  s.push('people')
  return s
})
const totalSteps = computed(() => steps.value.length)
const currentStepName = computed(() => steps.value[step.value - 1])

// Form state
const description = ref('')
const amount = ref('')
const startDate = ref('')
const endDate = ref('')
const singleDate = ref(true)
const submitting = ref(false)
const payerUserId = ref('')

// Workspace members marked going — the only valid payers for an expense
// (the backend rejects non-going subjects). Guest rows are excluded:
// guests don't pay, their shares bill to their host.
const payerOptions = computed(() => {
  return pool
    .getAll('attendance')
    .filter(
      (a) => a.eventId === props.event.id && a.status === 'going' && a.userId
    )
    .map((a) => {
      const m = pool.findBy('member', 'userId', a.userId!)
      return {
        value: a.userId!,
        label: m?.name || m?.email || 'Unknown',
      }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
})

// Calendar navigation state
const calendarYear = ref(new Date().getFullYear())
const calendarMonth = ref(new Date().getMonth())

// People state
const everyone = ref(true)
const selectedUserIds = ref<string[]>([])
const factorByUserId = ref<Record<string, number>>({})

// Empty when everyone shares
const participants = computed(() => {
  if (everyone.value) {
    return []
  } else {
    return selectedUserIds.value.map((userId) => ({
      userId,
      factor: factorByUserId.value[userId] ?? 1,
    }))
  }
})
// The same whatever order they were ticked in
const peopleChoice = computed(() =>
  JSON.stringify([
    everyone.value,
    [...participants.value].sort((a, b) => a.userId.localeCompare(b.userId)),
  ])
)
const openedWith = ref('')
const openedWithParticipants = ref<ExpenseParticipantInput[]>([])
const changedParticipants = computed(() => {
  if (peopleChoice.value !== openedWith.value) {
    return participants.value
  } else {
    return undefined
  }
})

const isEditing = computed(() => props.expense != null)

const modalTitle = computed(() =>
  isEditing.value ? 'Edit Expense' : 'Add Expense'
)

const eventHasDates = computed(
  () => props.event.startDate != null && props.event.endDate != null
)

// 0 while it can't be read
const parsedAmount = computed(() => parseAmount(amount.value) ?? 0)
// The stored amount can have more decimals than the editor shows
const openedWithAmount = ref(0)
const changedAmount = computed(() => {
  if (parsedAmount.value !== openedWithAmount.value) {
    return parsedAmount.value
  } else {
    return undefined
  }
})

const detailsValid = computed(() => {
  const desc = description.value.trim()
  return desc.length > 0 && parsedAmount.value > 0
})

const dateValid = computed(() => {
  return !!startDate.value && !!endDate.value
})

const canProceed = computed(() => {
  if (currentStepName.value === 'details') return detailsValid.value
  if (currentStepName.value === 'date') return dateValid.value
  if (currentStepName.value === 'people') {
    // In specific-people mode, require at least one person selected
    return everyone.value || selectedUserIds.value.length > 0
  }
  return true
})

const submitLabel = computed(() => {
  if (step.value < totalSteps.value) return 'Next'
  return isEditing.value ? 'Save' : 'Add Expense'
})

const loadingLabel = computed(() => {
  return isEditing.value ? 'Saving...' : 'Adding...'
})

function nextStep(): void {
  if (step.value < totalSteps.value) {
    step.value++
  }
}

function prevStep(): void {
  if (step.value > 1) {
    step.value--
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      step.value = 1

      if (props.expense) {
        description.value = props.expense.description
        amount.value = props.expense.amount.toFixed(2)
        openedWithAmount.value = parsedAmount.value
        startDate.value = props.expense.startDate
        endDate.value = props.expense.endDate
        singleDate.value = props.expense.startDate === props.expense.endDate
        // Payer is fixed once an expense exists.
        payerUserId.value = props.expense.userId ?? ''

        // Load existing participants with factors
        const participantIds = props.expense.participantIds ?? []
        if (participantIds.length > 0) {
          everyone.value = false
          const rows = participantIds
            .map((pid) => pool.get('expenseParticipant', pid))
            .filter((p): p is NonNullable<typeof p> => p !== undefined)
          selectedUserIds.value = rows.map((p) => p.userId)
          factorByUserId.value = Object.fromEntries(
            rows.map((p) => [p.userId, p.factor ?? 1])
          )
        } else {
          everyone.value = true
          selectedUserIds.value = []
          factorByUserId.value = {}
        }
        openedWith.value = peopleChoice.value
        openedWithParticipants.value = participants.value
      } else {
        description.value = ''
        amount.value = ''
        everyone.value = true
        selectedUserIds.value = []
        factorByUserId.value = {}
        singleDate.value = true
        // Default payer to the current user when they're attending; otherwise
        // pick the first attending member (or empty when nobody is attending,
        // in which case the page-level guard prevents getting here).
        const actor = authStore.currentUserId
        const actorIsAttending = payerOptions.value.some(
          (o) => o.value === actor
        )
        payerUserId.value = actorIsAttending
          ? actor!
          : (payerOptions.value[0]?.value ?? '')

        if (eventHasDates.value) {
          const userId = authStore.currentUserId
          const attendance = userId
            ? pool
                .getAll('attendance')
                .find(
                  (a) =>
                    a.eventId === props.event.id &&
                    a.userId === userId &&
                    a.status === 'going'
                )
            : null

          // Effective date range: the actor's attended days, else event dates
          const attendedRange =
            attendance &&
            attendanceDates(
              attendance,
              props.event.startDate!,
              props.event.endDate!
            )
          const rangeStart = attendedRange?.[0] ?? props.event.startDate!
          const rangeEnd =
            attendedRange?.[attendedRange.length - 1] ?? props.event.endDate!

          // If today falls within the range, default to today (most likely adding a recent expense)
          const today = localIsoDate()
          if (today >= rangeStart && today <= rangeEnd) {
            startDate.value = today
            endDate.value = today
            singleDate.value = true
          } else {
            startDate.value = rangeStart
            endDate.value = rangeEnd
            singleDate.value = rangeStart === rangeEnd
          }
        } else {
          const today = localIsoDate()
          startDate.value = today
          endDate.value = today
        }
      }

      // Initialize calendar to the start date's month
      if (startDate.value) {
        const [year, month] = startDate.value.split('-').map(Number) as [
          number,
          number,
        ]
        calendarYear.value = year
        calendarMonth.value = month - 1
      } else if (props.event.startDate) {
        const [year, month] = props.event.startDate.split('-').map(Number) as [
          number,
          number,
        ]
        calendarYear.value = year
        calendarMonth.value = month - 1
      }
    }
  }
)

async function handleSubmit(): Promise<void> {
  if (step.value < totalSteps.value) {
    nextStep()
    return
  }

  const desc = description.value.trim()
  const amt = parsedAmount.value
  if (!desc || amt <= 0) return
  if (!startDate.value || !endDate.value) return

  submitting.value = true
  try {
    if (props.expense) {
      await expensesStore.updateExpense(
        props.expense.id,
        {
          description: desc,
          amount: changedAmount.value,
          startDate: startDate.value,
          endDate: endDate.value,
          participants: changedParticipants.value,
          seenParticipants: openedWithParticipants.value,
        },
        props.expense
      )
    } else {
      const onBehalfOf =
        payerUserId.value && payerUserId.value !== authStore.currentUserId
          ? payerUserId.value
          : undefined
      await expensesStore.createExpense(
        props.event.id,
        desc,
        amt,
        startDate.value,
        endDate.value,
        participants.value,
        onBehalfOf
      )
    }
    emit('close')
  } finally {
    submitting.value = false
  }
}

function handleClose(): void {
  emit('close')
}
</script>

<template>
  <BaseModal
    :open="open"
    :title="modalTitle"
    size="lg"
    :prevent-close="submitting"
    @close="handleClose"
  >
    <form class="space-y-4" @submit.prevent="handleSubmit">
      <!-- Step indicator -->
      <div
        role="group"
        :aria-label="`Step ${step} of ${totalSteps}`"
        class="flex items-center justify-center gap-2"
        data-testid="wizard-steps"
      >
        <div
          v-for="s in totalSteps"
          :key="s"
          role="img"
          :aria-label="`Step ${s}${s === step ? ' (current)' : s < step ? ' (completed)' : ''}`"
          class="size-2 rounded-full"
          :class="s === step ? 'bg-rose-500' : 'bg-line'"
        />
      </div>

      <!-- Step 1: Details -->
      <WizardStepDetails
        v-if="currentStepName === 'details'"
        v-model:description="description"
        v-model:amount="amount"
        v-model:payer-user-id="payerUserId"
        :payer-options="isEditing ? undefined : payerOptions"
        :disabled="submitting"
      />

      <!-- Step 2: Date (only when event has dates or editing) -->
      <WizardStepDate
        v-if="currentStepName === 'date'"
        v-model:start-date="startDate"
        v-model:end-date="endDate"
        :event="event"
        :calendar-year="calendarYear"
        :calendar-month="calendarMonth"
        :single-date="singleDate"
        @update:calendar-year="calendarYear = $event"
        @update:calendar-month="calendarMonth = $event"
        @update:single-date="singleDate = $event"
      />

      <!-- Step: People -->
      <WizardStepPeople
        v-if="currentStepName === 'people'"
        v-model:selected-user-ids="selectedUserIds"
        v-model:factor-by-user-id="factorByUserId"
        :event="event"
        :start-date="startDate"
        :end-date="endDate"
        :everyone="everyone"
        :amount="parsedAmount"
        @update:everyone="everyone = $event"
      />

      <FormActions
        :submit-label="submitLabel"
        :loading-label="loadingLabel"
        :loading="submitting"
        :disabled="!canProceed"
        :cancel-label="step > 1 ? 'Back' : 'Cancel'"
        @cancel="step > 1 ? prevStep() : handleClose()"
      />
    </form>
  </BaseModal>
</template>
