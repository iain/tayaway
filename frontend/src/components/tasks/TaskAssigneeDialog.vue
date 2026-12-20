<script setup lang="ts">
import { computed } from 'vue'
import { CheckIcon } from '@heroicons/vue/20/solid'
import BaseModal from '@/components/common/BaseModal.vue'
import { useMembersStore } from '@/stores/members'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  open: boolean
  assigneeUserId: string | null
}>()

const emit = defineEmits<{
  close: []
  // null unassigns the task
  pick: [userId: string | null]
}>()

const membersStore = useMembersStore()
const authStore = useAuthStore()

interface Choice {
  userId: string | null
  label: string
}

// You first: taking a task yourself is the most common pick
const choices = computed<Choice[]>(() => {
  const me: Choice[] = []
  const others: Choice[] = []
  for (const member of membersStore.members) {
    if (member.userId === authStore.currentUserId) {
      me.push({ userId: member.userId, label: 'You' })
    } else {
      others.push({ userId: member.userId, label: member.name ?? member.email })
    }
  }
  return [...me, ...others, { userId: null, label: 'Nobody' }]
})
</script>

<template>
  <BaseModal :open="open" title="Assign to" size="sm" @close="emit('close')">
    <ul class="-mx-2 space-y-1">
      <li v-for="choice in choices" :key="choice.userId ?? 'nobody'">
        <button
          type="button"
          data-testid="assignee-choice"
          :aria-pressed="choice.userId === props.assigneeUserId"
          class="hover:bg-surface-sunken text-ink flex min-h-[44px] w-full items-center justify-between gap-2 rounded-md px-2 text-left text-base"
          @click="emit('pick', choice.userId)"
        >
          <span class="min-w-0 truncate">{{ choice.label }}</span>
          <CheckIcon
            v-if="choice.userId === props.assigneeUserId"
            class="size-5 shrink-0 text-rose-500"
            aria-hidden="true"
          />
        </button>
      </li>
    </ul>
  </BaseModal>
</template>
