<script setup lang="ts">
import { ref, watch } from 'vue'
import FormInput from '@/components/form/FormInput.vue'
import FormSelect from '@/components/form/FormSelect.vue'
import { TEXT_LIMITS } from '@/constants/limits'
import { parseAmount } from '@/utils/format'

defineProps<{
  disabled: boolean
  payerOptions?: { value: string; label: string }[]
}>()

const description = defineModel<string>('description', { required: true })
const amount = defineModel<string>('amount', { required: true })
const payerUserId = defineModel<string>('payerUserId', { required: true })

const amountError = ref('')
watch(amount, () => (amountError.value = ''))

function formatAmount(): void {
  amountError.value = ''

  if (!amount.value.trim()) return

  const parsed = parseAmount(amount.value)
  if (parsed === null) {
    amountError.value = 'Enter a valid amount'
  } else if (parsed === 0) {
    amountError.value = 'Amount must be greater than zero'
  } else {
    amount.value = parsed.toFixed(2)
  }
}
</script>

<template>
  <div class="space-y-4">
    <FormInput
      id="expense-description"
      v-model="description"
      label="Description"
      placeholder="What was this expense for?"
      data-testid="expense-description-input"
      autofocus
      :maxlength="TEXT_LIMITS.name"
      :disabled="disabled"
    />

    <div>
      <FormInput
        id="expense-amount"
        v-model="amount"
        label="Amount"
        placeholder="0.00"
        data-testid="expense-amount-input"
        prefix="€"
        inputmode="decimal"
        :disabled="disabled"
        @blur="formatAmount"
      />
      <p v-if="amountError" class="text-state-danger-ink mt-1 text-xs">
        {{ amountError }}
      </p>
    </div>

    <FormSelect
      v-if="payerOptions && payerOptions.length > 1"
      id="expense-payer"
      :model-value="payerUserId"
      label="Paid by"
      :options="payerOptions"
      :disabled="disabled"
      data-testid="expense-payer-select"
      @update:model-value="payerUserId = $event"
    />
  </div>
</template>
