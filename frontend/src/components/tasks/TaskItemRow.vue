<script setup lang="ts">
import { computed } from 'vue'
import {
  ArrowPathIcon,
  BellIcon,
  CalendarIcon,
  Bars3BottomLeftIcon,
  UserIcon,
} from '@heroicons/vue/16/solid'
import { repeatSummary } from './taskRepeat'
import ActionMenu from '@/components/common/ActionMenu.vue'
import type { ActionMenuAction } from '@/components/common/ActionMenu.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { useTaskAlertsStore } from '@/stores/taskAlerts'
import { useLocale } from '@/composables/useLocale'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import { deviceTimezone } from '@/utils/timezone'
import { taskItemMeta } from './taskItemMeta'
import { dueLabel, dueTooltip } from './taskDue'
import { getMemberName } from '@/utils/member'
import type { TaskSheetSection } from './TaskSheet.vue'
import type { PoolTaskItem } from '@/types/pool'
import { DateTime } from 'luxon'

const props = defineProps<{
  item: PoolTaskItem
  highlighted?: boolean
  /** History rows aren't draggable — their order is completion time. */
  inHistory?: boolean
  /** Its task sheet is open */
  open?: boolean
}>()

const emit = defineEmits<{
  toggle: [item: PoolTaskItem]
  delete: [item: PoolTaskItem]
  // The section is where the sheet opens: null for its top
  open: [item: PoolTaskItem, section: TaskSheetSection | null]
  highlight: [item: PoolTaskItem]
}>()

const pool = useObjectPoolStore()
const workspaceStore = useWorkspaceStore()
const authStore = useAuthStore()
const taskAlertsStore = useTaskAlertsStore()
const { locale } = useLocale()
const { now } = useMinuteTicker()

const hasNote = computed(() => Boolean(props.item.description?.trim()))

const due = computed(() => {
  if (props.item.due) {
    const task = { ...props.item, due: props.item.due }
    const timeZone =
      workspaceStore.currentWorkspace?.timezone ?? deviceTimezone()
    const viewerZone = authStore.user?.timezone ?? deviceTimezone()
    return {
      ...dueLabel(task, timeZone, now.value, locale.value),
      tooltip: dueTooltip(task, timeZone, viewerZone, locale.value),
    }
  } else {
    return null
  }
})

// A one-line row's height, from the row's top edge, centred on the first line
const besideFirstLine = '-my-1.5 flex h-11 shrink-0 items-center'

// In the history a task's due date is past news, and a done occurrence of a
// repeat can even be due tomorrow: when it was done is what matters there
const doneOn = computed(() => {
  if (props.inHistory && props.item.completedAt) {
    const zone = authStore.user?.timezone ?? deviceTimezone()
    const done = DateTime.fromISO(props.item.completedAt, {
      locale: locale.value,
    }).setZone(zone)
    if (done.hasSame(DateTime.now().setZone(zone), 'year')) {
      return done.toLocaleString({ month: 'short', day: 'numeric' })
    } else {
      return done.toLocaleString(DateTime.DATE_MED)
    }
  } else {
    return null
  }
})

// A finished occurrence keeps no rule, so only the open one shows it
const repeats = computed(() => {
  const rule = props.item.recurrenceRules?.[0]
  if (rule) {
    return repeatSummary(rule, props.item.repeatFrom)
  } else {
    return null
  }
})

const assignee = computed(() => {
  // A copy saved by an older version has no assigneeUserId at all
  const userId = props.item.assigneeUserId
  if (!userId) {
    return null
  } else if (userId === authStore.currentUserId) {
    return 'You'
  } else {
    return getMemberName(userId, pool)
  }
})

// The user's own reminder; a partner's never reaches this device
const alertOffset = computed(
  () => taskAlertsStore.alertFor(props.item.id)?.trigger.offset ?? null
)

const menuActions = computed<ActionMenuAction[]>(() => [
  {
    label: 'Schedule…',
    testid: 'due-date-button',
    onPick: () => emit('open', props.item, 'schedule'),
  },
  {
    label: 'Assign to…',
    testid: 'assign-button',
    onPick: () => emit('open', props.item, 'assignee'),
  },
  {
    label: 'Delete task',
    danger: true,
    testid: 'delete-item-button',
    shortcut: '⌫',
    onPick: () => emit('delete', props.item),
  },
])

// Surfaced in the overflow menu so the row itself stays a clean tap target.
// A getter (not a computed bound into the row) so the member lookup and
// date formatting only run once the menu is opened, not on every row render.
function menuMeta(): string[] {
  return taskItemMeta(props.item, pool, locale.value)
}
</script>

<template>
  <li
    class="-mx-2 flex min-h-[44px] items-start gap-2 rounded px-2 py-1.5 sm:gap-3"
    :class="{
      'bg-surface-sunken': highlighted || open,
      'outline-line outline-1 -outline-offset-1': open,
    }"
    :data-item-id="item.id"
    :data-highlighted="highlighted ? 'true' : undefined"
    data-testid="task-item-row"
    @mouseenter="emit('highlight', item)"
  >
    <!-- The handle, checkbox and menu each sit in a box the height of a
         one-line row, so they line up with the text's first line, and the
         details of a task go below it without moving it -->
    <span v-if="!inHistory" :class="besideFirstLine">
      <span
        class="item-drag-handle text-ink-muted hover:text-ink -m-1 shrink-0 cursor-grab touch-none p-1"
        data-testid="task-item-drag-handle"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          class="size-4"
          fill="currentColor"
          viewBox="0 0 24 24"
        >
          <circle cx="9" cy="5" r="1.5" />
          <circle cx="15" cy="5" r="1.5" />
          <circle cx="9" cy="12" r="1.5" />
          <circle cx="15" cy="12" r="1.5" />
          <circle cx="9" cy="19" r="1.5" />
          <circle cx="15" cy="19" r="1.5" />
        </svg>
      </span>
    </span>

    <!-- Bigger tap target than the checkbox itself, but does NOT cover the text.
         aria-label carries the item content so each checkbox is identifiable to
         a screen reader (the content is a separate button, not in the label). -->
    <span :class="besideFirstLine">
      <label class="-m-1 cursor-pointer p-1">
        <input
          type="checkbox"
          :checked="!!item.completedAt"
          :aria-label="`Mark ${item.content} complete`"
          class="size-6 cursor-pointer accent-rose-500"
          @change="emit('toggle', item)"
        />
      </label>
    </span>

    <!-- The text and its details are one target: a 44px row to tap
         rather than 16px details, read out as one. The details sit under
         the text, so a long task keeps the row's width. -->
    <button
      type="button"
      data-testid="task-item-open"
      :aria-current="open ? 'true' : undefined"
      class="focus-visible:outline-focus -my-1.5 flex min-h-[44px] min-w-0 flex-1 flex-col items-start rounded py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="emit('open', item, null)"
    >
      <span
        data-testid="task-item-content"
        class="w-full text-base break-words hyphens-auto"
        :class="item.completedAt ? 'text-ink-muted line-through' : 'text-ink'"
        :data-completed="item.completedAt ? 'true' : undefined"
        >{{ item.content }}</span
      >
      <span
        v-if="doneOn || due || assignee || hasNote"
        class="mt-0.5 flex max-w-full min-w-0 items-center gap-3 text-xs"
      >
        <span
          v-if="doneOn"
          data-testid="task-item-done"
          class="text-ink-muted shrink-0"
          >Done {{ doneOn }}</span
        >
        <span
          v-else-if="due"
          :title="due.tooltip"
          class="flex shrink-0 items-center gap-1"
          :class="
            due.overdue ? 'text-state-danger-ink font-medium' : 'text-ink-muted'
          "
        >
          <CalendarIcon class="size-3.5" aria-hidden="true" />
          <span class="sr-only">{{
            due.overdue ? ', overdue, due' : ', due'
          }}</span>
          <span
            data-testid="task-item-due"
            :data-overdue="due.overdue ? 'true' : undefined"
            >{{ due.text }}</span
          >
          <span
            v-if="alertOffset"
            data-testid="task-item-alert"
            title="Reminder set"
          >
            <BellIcon class="size-3.5" aria-hidden="true" />
            <span class="sr-only">, reminder set</span>
          </span>
          <span v-if="repeats" data-testid="task-item-repeat" :title="repeats">
            <ArrowPathIcon class="size-3.5" aria-hidden="true" />
            <span class="sr-only">, {{ repeats.toLowerCase() }}</span>
          </span>
        </span>
        <!-- The name keeps a few letters on a narrow row: who has it is the
             point of a shared list -->
        <span
          v-if="assignee"
          class="text-ink-muted flex min-w-[5ch] items-center gap-1"
        >
          <UserIcon class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="sr-only">, assigned to</span>
          <span data-testid="task-item-assignee" class="truncate">{{
            assignee
          }}</span>
        </span>
        <span
          v-if="hasNote"
          data-testid="task-item-note"
          title="Has a note"
          class="text-ink-muted shrink-0"
        >
          <Bars3BottomLeftIcon class="size-3.5" aria-hidden="true" />
          <span class="sr-only">, has a note</span>
        </span>
      </span>
    </button>

    <span :class="besideFirstLine">
      <ActionMenu
        :label="`Options for ${item.content}`"
        :title="item.content"
        :actions="menuActions"
        :meta="menuMeta"
        trigger-testid="item-menu-button"
      />
    </span>
  </li>
</template>
