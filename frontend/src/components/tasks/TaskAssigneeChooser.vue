<script setup lang="ts">
import { computed } from 'vue'
import { CheckIcon } from '@heroicons/vue/20/solid'
import AppAvatar from '@/components/common/AppAvatar.vue'
import { useMembersStore } from '@/stores/members'
import { useAuthStore } from '@/stores/auth'
import { getInitials } from '@/utils/member'

const props = defineProps<{
  // The task's, which needn't be the current one
  workspaceId: string
  assigneeUserId: string | null
}>()

const emit = defineEmits<{
  // null unassigns the task
  pick: [userId: string | null]
}>()

const membersStore = useMembersStore()
const authStore = useAuthStore()

interface Choice {
  userId: string
  label: string
  initials: string
}

// You first: taking a task yourself is the most common pick. "Nobody" isn't
// among them: it sits above, apart, where a long list can't push it out of
// sight, and marked when it's the case, so no one else looks chosen.
const choices = computed<Choice[]>(() => {
  const me: Choice[] = []
  const others: Choice[] = []
  for (const member of membersStore.membersIn(props.workspaceId)) {
    const initials = getInitials(member)
    if (member.userId === authStore.currentUserId) {
      me.push({ userId: member.userId, label: 'You', initials })
    } else {
      const label = member.name ?? member.email
      others.push({ userId: member.userId, label, initials })
    }
  }
  return [...me, ...others]
})
</script>

<template>
  <!-- The list scrolls on its own, so the sheet around it stays in view
       however many members there are -->
  <ul
    data-testid="task-assignee-chooser"
    class="-mx-2 max-h-[50vh] space-y-1 overflow-y-auto"
  >
    <li>
      <button
        type="button"
        data-testid="assignee-choice"
        :aria-pressed="!assigneeUserId"
        class="hover:bg-surface-sunken text-ink-muted flex min-h-[44px] w-full items-center gap-3 rounded-md px-2 text-left text-base"
        @click="emit('pick', null)"
      >
        <span
          class="border-line size-8 shrink-0 rounded-full border border-dashed"
          aria-hidden="true"
        />
        <span data-testid="assignee-name" class="min-w-0 flex-1 truncate"
          >Nobody</span
        >
        <CheckIcon
          v-if="!assigneeUserId"
          class="size-5 shrink-0 text-rose-500"
          aria-hidden="true"
        />
      </button>
    </li>
    <li role="separator" class="border-line-faint mx-2 border-t" />
    <li v-for="choice in choices" :key="choice.userId">
      <button
        type="button"
        data-testid="assignee-choice"
        :aria-pressed="choice.userId === props.assigneeUserId"
        class="hover:bg-surface-sunken text-ink flex min-h-[44px] w-full items-center gap-3 rounded-md px-2 text-left text-base"
        @click="emit('pick', choice.userId)"
      >
        <AppAvatar :initials="choice.initials" size="sm" aria-hidden="true" />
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
</template>
