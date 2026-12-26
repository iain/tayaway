<script setup lang="ts">
import { ref } from 'vue'
import { useChoreRostersStore } from '@/stores/choreRosters'
import { useEditor } from '@/composables/useEditor'
import type { PoolChore } from '@/types/pool'
import AnchoredPopover from '@/components/common/AnchoredPopover.vue'
import TextButton from '@/components/common/TextButton.vue'
import EditorError from '@/components/form/EditorError.vue'
import AppButton from '@/components/common/AppButton.vue'

const props = defineProps<{
  chore: PoolChore
  anchorEl: HTMLElement
  rosterId: string
}>()

const emit = defineEmits<{
  close: []
}>()

const choreRostersStore = useChoreRostersStore()
const inputRef = ref<HTMLInputElement | null>(null)
const editor = useEditor({
  values: () => ({ time: props.chore.time ?? '' }),
  save: ({ time }, seen) =>
    choreRostersStore.updateChore(
      props.rosterId,
      props.chore.id,
      { time: time || null },
      seen
    ),
})
editor.open()

async function handleSave() {
  // Firefox commits a partially-typed minute (a lone "0", which it still
  // shows as "00") to the time input only on blur, firing 'change' rather
  // than the 'input' event v-model listens to — so the draft can read ''
  // mid-edit and we'd silently save nothing. Blur to force the commit, then
  // read the element itself rather than the lagging draft.
  inputRef.value?.blur()
  editor.draft.time = inputRef.value?.value || editor.draft.time
  await editor.save()
  closeWhenSaved()
}

async function handleClear() {
  await editor.send({ time: '' })
  closeWhenSaved()
}

function closeWhenSaved() {
  if (!editor.isOpen) {
    emit('close')
  }
}
</script>

<template>
  <AnchoredPopover
    :anchor-el="anchorEl"
    aria-label="Edit reminder time"
    @close="emit('close')"
  >
    <label
      :for="`chore-time-${chore.id}`"
      class="text-ink-muted mb-2 block text-xs font-medium"
    >
      Reminder time for {{ chore.name }}
    </label>

    <input
      :id="`chore-time-${chore.id}`"
      ref="inputRef"
      v-model="editor.draft.time"
      :disabled="editor.saving"
      type="time"
      class="bg-surface-sunken text-ink outline-line focus:outline-focus mb-3 block w-full rounded-md px-2 py-1 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm"
      @keydown.enter="handleSave"
    />

    <EditorError :message="editor.error" class="mb-3" />

    <div class="flex items-center justify-between">
      <TextButton
        v-if="chore.time"
        variant="danger"
        :disabled="editor.saving"
        @click="handleClear"
      >
        Clear
      </TextButton>
      <span v-else />
      <AppButton size="sm" :loading="editor.saving" @click="handleSave">
        Save
      </AppButton>
    </div>
  </AnchoredPopover>
</template>
