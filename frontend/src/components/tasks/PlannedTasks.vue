<script setup lang="ts">
import { useWorkspaceTaskLists } from '@/composables/useWorkspaceTaskLists'
import { computed, onUnmounted, ref } from 'vue'
import { CalendarDaysIcon } from '@heroicons/vue/24/outline'
import BaseCard from '@/components/common/BaseCard.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import TaskItemRow from './TaskItemRow.vue'
import { sortTaskLists } from './sortTaskLists'
import {
  plannedDueText,
  plannedGroups,
  type PlannedGroupKey,
} from './plannedGroups'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { useLocale } from '@/composables/useLocale'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import { deviceTimezone } from '@/utils/timezone'
import type { PoolTaskItem } from '@/types/pool'

// What's due, and when, across the open workspace's lists
const props = defineProps<{
  assignedToMe: boolean
  highlightedItemId?: string | null
  openItemId?: string | null
}>()

const emit = defineEmits<{
  open: [item: PoolTaskItem]
  highlight: [itemId: string]
  unhighlight: [itemId: string]
}>()

const pool = useObjectPoolStore()
const taskItemsStore = useTaskItemsStore()
const workspaceStore = useWorkspaceStore()
const authStore = useAuthStore()
const { locale } = useLocale()
const { now } = useMinuteTicker()

const HEADINGS: Record<PlannedGroupKey, string> = {
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'Next 7 days',
  later: 'Later',
}

// A task you just ticked off stays in place for a beat, as in a list,
// so it doesn't jump out from under your finger
const SINK_HOLD_MS = 900
const heldIds = ref<Set<string>>(new Set())
const sinkTimers = new Map<string, ReturnType<typeof setTimeout>>()

const timeZone = computed(
  () => workspaceStore.currentWorkspace?.timezone ?? deviceTimezone()
)

// The workspace's lists, in the order Lists shows them
const workspaceTaskLists = useWorkspaceTaskLists()
const lists = computed(() => sortTaskLists(workspaceTaskLists.value))

const listNames = computed(
  () => new Map(lists.value.map((list) => [list.id, list.name]))
)

function isShown(item: PoolTaskItem): boolean {
  if (!listNames.value.has(item.taskListId)) {
    return false
  } else if (props.assignedToMe) {
    return item.assigneeUserId === authStore.currentUserId
  } else {
    return true
  }
}

const groups = computed(() =>
  plannedGroups(
    pool.getAll('taskItem').filter(isShown),
    timeZone.value,
    now.value,
    {
      held: heldIds.value,
      listOrder: lists.value.map((list) => list.id),
    }
  ).map((group) => ({
    ...group,
    heading: HEADINGS[group.key],
    rows: group.items.map((item) => ({
      item,
      planned: {
        dueText: plannedDueText(
          item,
          group.key,
          timeZone.value,
          locale.value,
          now.value
        ),
        listName: listNames.value.get(item.taskListId) ?? '',
      },
    })),
  }))
)

// The order j and k walk, which is the order on screen
const items = computed(() =>
  groups.value.flatMap((group) => group.rows.map((row) => row.item))
)

function release(id: string): void {
  clearTimeout(sinkTimers.get(id))
  sinkTimers.delete(id)
  const next = new Set(heldIds.value)
  next.delete(id)
  heldIds.value = next
}

async function toggleItem(item: PoolTaskItem): Promise<void> {
  const completing = !item.completedAt
  clearTimeout(sinkTimers.get(item.id))
  if (completing) {
    heldIds.value = new Set(heldIds.value).add(item.id)
    sinkTimers.set(
      item.id,
      setTimeout(() => release(item.id), SINK_HOLD_MS)
    )
  } else {
    release(item.id)
  }
  try {
    await taskItemsStore.updateItem(item.taskListId, item.id, {
      completed: completing,
    })
  } catch {
    // The store says what went wrong; the task stays as it was
    release(item.id)
  }
}

onUnmounted(() => {
  for (const timer of sinkTimers.values()) clearTimeout(timer)
  sinkTimers.clear()
})

defineExpose({ items, toggleItem })
</script>

<template>
  <!-- A timeline reads down one column, not across the page -->
  <div class="max-w-3xl space-y-4">
    <section
      v-for="group in groups"
      :key="group.key"
      data-testid="planned-group"
    >
      <BaseCard>
        <div class="px-4 py-4 sm:px-6">
          <h2
            class="mb-3 text-base font-semibold"
            :class="group.key === 'overdue' ? 'text-state-danger-ink' : ''"
          >
            {{ group.heading }}
          </h2>
          <ul class="divide-line-faint divide-y">
            <TaskItemRow
              v-for="row in group.rows"
              :key="row.item.id"
              :item="row.item"
              :planned="row.planned"
              :highlighted="row.item.id === highlightedItemId"
              :open="row.item.id === openItemId"
              @toggle="toggleItem"
              @open="emit('open', $event)"
              @highlight="emit('highlight', $event.id)"
              @unhighlight="emit('unhighlight', $event.id)"
            />
          </ul>
        </div>
      </BaseCard>
    </section>
    <EmptyState
      v-if="groups.length === 0"
      data-testid="planned-empty"
      :icon="CalendarDaysIcon"
      :heading-level="2"
      :heading="assignedToMe ? 'Nothing planned for you' : 'Nothing planned'"
      :description="
        assignedToMe
          ? 'Your tasks with a due date show up here.'
          : 'Tasks with a due date show up here.'
      "
    />
  </div>
</template>
