<script setup lang="ts">
import { computed } from 'vue'
import { CheckIcon } from '@heroicons/vue/20/solid'
import BaseModal from '@/components/common/BaseModal.vue'
import AppAvatar from '@/components/common/AppAvatar.vue'
import { useMembersStore } from '@/stores/members'
import { useAuthStore } from '@/stores/auth'
import { getInitials } from '@/utils/member'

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
  // None for "Nobody"
  initials: string | null
}

// You first: taking a task yourself is the most common pick. Nobody comes
// next, where a long list can't push it out of sight, and only when there's
// someone to take the task off.
const choices = computed<Choice[]>(() => {
  const me: Choice[] = []
  const others: Choice[] = []
  for (const member of membersStore.members) {
    const initials = getInitials(member)
    if (member.userId === authStore.currentUserId) {
      me.push({ userId: member.userId, label: 'You', initials })
    } else {
      const label = member.name ?? member.email
      others.push({ userId: member.userId, label, initials })
    }
  }
  const nobody: Choice[] = []
  if (props.assigneeUserId) {
    nobody.push({ userId: null, label: 'Nobody', initials: null })
  }
  return [...me, ...nobody, ...others]
})
</script>

<template>
  <BaseModal :open="open" title="Assign to" size="sm" @close="emit('close')">
    <!-- The list scrolls on its own, so the title stays in view however
         many members there are -->
    <ul class="-mx-2 max-h-[60vh] space-y-1 overflow-y-auto">
      <li v-for="choice in choices" :key="choice.userId ?? 'nobody'">
        <button
          type="button"
          data-testid="assignee-choice"
          :aria-pressed="choice.userId === props.assigneeUserId"
          class="hover:bg-surface-sunken text-ink flex min-h-[44px] w-full items-center gap-3 rounded-md px-2 text-left text-base"
          @click="emit('pick', choice.userId)"
        >
          <AppAvatar
            v-if="choice.initials"
            :initials="choice.initials"
            size="sm"
            aria-hidden="true"
          />
          <span
            v-else
            class="border-line size-8 shrink-0 rounded-full border border-dashed"
            aria-hidden="true"
          />
          <span data-testid="assignee-name" class="min-w-0 flex-1 truncate">{{
            choice.label
          }}</span>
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
