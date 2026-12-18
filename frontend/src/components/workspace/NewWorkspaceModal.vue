<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue'
import BaseModal from '@/components/common/BaseModal.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormActions from '@/components/form/FormActions.vue'
import FormRadioGroup from '@/components/form/FormRadioGroup.vue'
import type { WorkspaceArea } from '@/utils/workspaceAreas'
import { useWorkspaceStore } from '@/stores/workspace'
import { deviceTimezone } from '@/utils/timezone'
import { TEXT_LIMITS } from '@/constants/limits'

defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; created: [workspaceId: string] }>()

const workspaceStore = useWorkspaceStore()

const name = ref('')
const purpose = ref('everything')
const creating = ref(false)

const purposeOptions = [
  { id: 'everything', label: 'Events and tasks' },
  {
    id: 'tasks',
    label: 'Just tasks',
    description: 'Shared lists only. You can add events later in settings.',
  },
]

function areasFor(choice: string): WorkspaceArea[] {
  if (choice === 'tasks') {
    return ['tasks']
  } else {
    return ['events', 'tasks']
  }
}
const createError = ref<string | null>(null)

// Opening the dialog puts focus on its close button (that's what showModal
// does with the first focusable element), so claim it back for the field
// they came here to fill in. After a tick: BaseModal calls showModal from
// its own onMounted.
const nameInputRef =
  useTemplateRef<InstanceType<typeof FormInput>>('nameInputRef')

onMounted(async () => {
  await nextTick()
  nameInputRef.value?.focus()
})

// The layout mounts this only while open, so each open starts from the
// initial state above — no reset needed on the way in or out.
//
// The name and what it's for are asked for. The zone starts as the creator's
// own, which is right nearly always and is a click away in the workspace's
// settings when it isn't — not worth another field in the way of getting
// started.
async function submit(): Promise<void> {
  if (creating.value || name.value.trim().length === 0) return
  creating.value = true
  createError.value = null
  try {
    const { workspaceId } = await workspaceStore.createWorkspace(
      name.value.trim(),
      deviceTimezone(),
      areasFor(purpose.value)
    )
    emit('created', workspaceId)
    emit('close')
  } catch {
    createError.value = "Couldn't create the workspace. Try again."
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <BaseModal
    :open="open"
    title="New workspace"
    size="sm"
    @close="emit('close')"
  >
    <form @submit.prevent="submit">
      <FormInput
        id="new-workspace-name"
        ref="nameInputRef"
        v-model="name"
        label="Name"
        placeholder="Household, Ski trip crew, …"
        :maxlength="TEXT_LIMITS.name"
        required
      />

      <FormRadioGroup
        v-model="purpose"
        class="mt-6"
        name="new-workspace-purpose"
        legend="What's it for?"
        :options="purposeOptions"
      />

      <p
        v-if="createError"
        role="alert"
        class="text-state-danger-ink mt-2 text-sm"
      >
        {{ createError }}
      </p>

      <FormActions
        submit-label="Create"
        loading-label="Creating..."
        submit-testid="create-workspace-button"
        :loading="creating"
        :disabled="name.trim().length === 0"
        @cancel="emit('close')"
      />
    </form>
  </BaseModal>
</template>
