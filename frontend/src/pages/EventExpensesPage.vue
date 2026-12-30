<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useHydratedEvent } from '@/composables/useHydratedEvent'
import { useWhenEventArrives } from '@/composables/useWhenEventArrives'
import { api } from '@/api/client'
import ExpenseRow from '@/components/expenses/ExpenseRow.vue'
import LedgerAmount from '@/components/common/LedgerAmount.vue'
import AddExpenseModal from '@/components/expenses/AddExpenseModal.vue'
import ExpenseSplit from '@/components/expenses/ExpenseSplit.vue'
import SettlementSection from '@/components/expenses/SettlementSection.vue'
import BaseModal from '@/components/common/BaseModal.vue'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PageHeader from '@/components/common/PageHeader.vue'
import EventNotFound from '@/components/events/EventNotFound.vue'
import { BanknotesIcon, CurrencyEuroIcon } from '@heroicons/vue/24/outline'
import { useExpenseActions } from '@/composables/useExpenseActions'
import type { PoolApiResponse, PoolExpense } from '@/types/pool'

const route = useRoute()
const { pendingAdd, resetAdd } = useExpenseActions()
const authStore = useAuthStore()
const pool = useObjectPoolStore()
const { currentUserId } = storeToRefs(authStore)

const isModalOpen = ref(false)
const editingExpense = ref<PoolExpense | undefined>(undefined)
const showRsvpDialog = ref(false)

watch(pendingAdd, (val) => {
  if (val) {
    resetAdd()
    openAdd()
  }
})

function openAdd() {
  // Any workspace member can file an expense, but the *subject* must be
  // attending. Block opening the modal only when nobody is attending — the
  // RSVP-required dialog still makes sense in that case (filer or someone
  // else has to attend first).
  if (!hasAttendees.value) {
    showRsvpDialog.value = true
    return
  }
  editingExpense.value = undefined
  isModalOpen.value = true
}

function openEdit(expense: PoolExpense) {
  editingExpense.value = expense
  isModalOpen.value = true
}

function closeModal() {
  isModalOpen.value = false
  editingExpense.value = undefined
}

const eventId = computed(() => route.params.id as string)

// Hydrated so SettlementSection gets attendances with resolved attendees.
const { event, isLoading } = useHydratedEvent(eventId)

const expenses = computed(() =>
  pool
    .getAll('expense')
    .filter((e) => e.eventId === eventId.value)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
)

const total = computed(() =>
  expenses.value.reduce((sum, e) => sum + e.amount, 0)
)

const hasAttendees = computed(() =>
  pool
    .getAll('attendance')
    .some((a) => a.eventId === eventId.value && a.status === 'going')
)

useWhenEventArrives(
  () => event.value,
  async () => {
    await Promise.all([
      api.get<PoolApiResponse>(`/expenses?event_id=${eventId.value}`),
      api.get<PoolApiResponse>(`/events/${eventId.value}/attendances`),
      api.get<PoolApiResponse>(`/settlements?event_id=${eventId.value}`),
    ])
  }
)
</script>

<template>
  <div>
    <div v-if="isLoading" class="text-ink-muted">Loading…</div>
    <EventNotFound v-else-if="!event" :event-id="eventId" />

    <div v-else>
      <PageHeader title="Expenses" size="sm" :icon="BanknotesIcon">
        <template #subtitle>
          <span data-testid="expenses-total">
            <LedgerAmount :amount="total" /> total
          </span>
        </template>
        <AppButton v-if="expenses.length > 0" @click="openAdd"
          >Add expense</AppButton
        >
      </PageHeader>

      <div v-if="expenses.length > 0" class="mb-6 space-y-3">
        <ExpenseRow
          v-for="expense in expenses"
          :key="expense.id"
          :expense="expense"
          :event="event"
          :current-user-id="currentUserId"
          @edit="openEdit"
        />
      </div>

      <EmptyState
        v-else
        :icon="CurrencyEuroIcon"
        heading="No expenses yet"
        description="Add your first expense to start tracking costs."
      >
        <AppButton @click="openAdd">Add expense</AppButton>
      </EmptyState>

      <AddExpenseModal
        :open="isModalOpen"
        :event="event"
        :expense="editingExpense"
        @close="closeModal"
      />

      <BaseModal
        :open="showRsvpDialog"
        title="RSVP required"
        size="sm"
        @close="showRsvpDialog = false"
      >
        <p data-testid="rsvp-required-dialog" class="text-ink-muted text-sm">
          Nobody has RSVP'd as attending yet. Costs are split among attendees
          only, so at least one person needs to RSVP first.
        </p>
        <div class="mt-6 flex justify-end gap-3">
          <TextButton variant="secondary" @click="showRsvpDialog = false">
            Cancel
          </TextButton>
          <AppButton
            :to="`/events/${eventId}/rsvp`"
            autofocus
            @click="showRsvpDialog = false"
          >
            Go to RSVP
          </AppButton>
        </div>
      </BaseModal>

      <ExpenseSplit
        v-if="event && expenses.length > 0"
        :event="event"
        :total="total"
      />

      <SettlementSection
        v-if="event && expenses.length > 0"
        :event="event"
        :current-user-id="currentUserId"
      />
    </div>
  </div>
</template>
