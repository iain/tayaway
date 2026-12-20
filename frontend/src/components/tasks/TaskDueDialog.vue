<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import TextButton from '@/components/common/TextButton.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormActions from '@/components/form/FormActions.vue'
import type { PoolTaskItem } from '@/types/pool'

const props = defineProps<{
  open: boolean
  item: PoolTaskItem
}>()

const emit = defineEmits<{
  close: []
  // JSCalendar's Task fields; a null due removes it
  save: [changes: { due: string | null; showWithoutTime: boolean }]
}>()

const date = ref('')
const time = ref('')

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
    }
  },
  { immediate: true }
)

const idPrefix = computed(() => `task-due-${props.item.id}`)

function save(): void {
  if (time.value) {
    emit('save', {
      due: `${date.value}T${time.value}:00`,
      showWithoutTime: false,
    })
  } else {
    emit('save', { due: `${date.value}T00:00:00`, showWithoutTime: true })
  }
}

function remove(): void {
  emit('save', { due: null, showWithoutTime: false })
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
      <TextButton v-if="item.due" variant="danger" @click="remove">
        Remove due date
      </TextButton>
      <FormActions
        :disabled="!date"
        submit-testid="save-due-button"
        @cancel="emit('close')"
      />
    </form>
  </BaseModal>
</template>
