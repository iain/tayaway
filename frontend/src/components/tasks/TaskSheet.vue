<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowPathIcon,
  BellIcon,
  CalendarIcon,
  ChevronLeftIcon,
  UserIcon,
  XMarkIcon,
} from '@heroicons/vue/20/solid'
import IconButton from '@/components/common/IconButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import TaskScheduleForm, { type DueChanges } from './TaskScheduleForm.vue'
import TaskAssigneeChooser from './TaskAssigneeChooser.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useTaskItemsStore } from '@/stores'
import { useTaskAlertsStore } from '@/stores/taskAlerts'
import { useWorkspaceStore } from '@/stores/workspace'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useUndoDelete } from '@/composables/useUndoDelete'
import { useLocale } from '@/composables/useLocale'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import { deviceTimezone } from '@/utils/timezone'
import { getMemberName } from '@/utils/member'
import { TEXT_LIMITS } from '@/constants/limits'
import { dueLabel } from './taskDue'
import { repeatSummary, sameRule } from './taskRepeat'
import { taskItemMeta } from './taskItemMeta'
import type { PoolTaskItem } from '@/types/pool'

export type TaskSheetSection = 'schedule' | 'assignee'

// One place for everything about a task (doc/tasks/task-sheet-and-planned.md):
// its title, note, schedule and assignee. A panel beside the lists on a wide
// screen, the whole screen on a phone. Not modal: the lists stay usable.
const props = defineProps<{
  itemId: string
  // Opened from the row's menu at that part
  section?: TaskSheetSection | null
}>()

const emit = defineEmits<{
  close: []
}>()

const NOTE_SAVE_DELAY_MS = 800

const pool = useObjectPoolStore()
const taskItemsStore = useTaskItemsStore()
const taskAlertsStore = useTaskAlertsStore()
const workspaceStore = useWorkspaceStore()
const authStore = useAuthStore()
const notifications = useNotificationsStore()
const { undoableDelete } = useUndoDelete()
const { locale } = useLocale()
const { now } = useMinuteTicker()

const item = computed(() => pool.get('taskItem', props.itemId))
const taskList = computed(() => {
  if (item.value) {
    return pool.get('taskList', item.value.taskListId)
  } else {
    return undefined
  }
})

const sheet = ref<HTMLElement | null>(null)
const titleInput = ref<HTMLInputElement | null>(null)
const title = ref(item.value?.content ?? '')
// What the title was last saved as here, or last synced as: the store may
// not show a save yet when the field loses focus right after it
let savedTitle = title.value
const note = ref(item.value?.description ?? '')
// Like savedTitle, for the note
let savedNote = note.value
const scheduleOpen = ref(props.section === 'schedule')
const assigneeOpen = ref(props.section === 'assignee')
let deletingHere = false
let noteTimer: ReturnType<typeof setTimeout> | undefined

const titleId = computed(() => `task-sheet-title-${props.itemId}`)
const noteId = computed(() => `task-sheet-note-${props.itemId}`)

// A partner's change shows, unless you're in the middle of your own
watch(
  () => item.value?.content,
  (content) => {
    if (content !== undefined) {
      savedTitle = content
      if (document.activeElement !== titleInput.value) {
        title.value = content
      }
    }
  }
)
watch(
  () => item.value?.description,
  (description) => {
    savedNote = description ?? ''
    if (noteTimer === undefined && !noteFocused.value) {
      note.value = description ?? ''
    }
  }
)

// Gone from under the sheet: deleted here, by a partner, or with its list
watch(item, (current) => {
  if (!current) {
    if (!deletingHere) {
      notifications.showInfo('This task was deleted.')
    }
    emit('close')
  }
})

const noteFocused = ref(false)

const timeZone = computed(
  () => workspaceStore.currentWorkspace?.timezone ?? deviceTimezone()
)

const alertOffset = computed(
  () => taskAlertsStore.alertFor(props.itemId)?.trigger.offset ?? null
)

const scheduleSummary = computed(() => {
  const current = item.value
  if (current?.due) {
    const task = { ...current, due: current.due }
    return dueLabel(task, timeZone.value, now.value, locale.value).text
  } else {
    return 'No date'
  }
})

const repeats = computed(() => {
  const rule = item.value?.recurrenceRules?.[0]
  if (rule) {
    return repeatSummary(rule, item.value?.repeatFrom ?? null)
  } else {
    return null
  }
})

const assigneeName = computed(() => {
  const userId = item.value?.assigneeUserId
  if (!userId) {
    return 'Nobody'
  } else if (userId === authStore.currentUserId) {
    return 'You'
  } else {
    return getMemberName(userId, pool)
  }
})

// Links in a note open from here: a text box can't make them clickable
const noteLinks = computed(
  () => note.value.match(/https?:\/\/[^\s<>"]+/g) ?? []
)

const meta = computed(() => {
  if (item.value) {
    return taskItemMeta(item.value, pool, locale.value)
  } else {
    return []
  }
})

function listId(): string {
  return item.value!.taskListId
}

async function update(
  changes: Parameters<typeof taskItemsStore.updateItem>[2]
): Promise<void> {
  try {
    await taskItemsStore.updateItem(listId(), props.itemId, changes)
  } catch {
    // error shown via store
  }
}

function saveTitle(): void {
  const content = title.value.trim()
  if (!item.value) {
    return
  }
  if (content && content !== savedTitle.trim()) {
    savedTitle = content
    void update({ content })
  } else {
    title.value = savedTitle
  }
}

function noteChanged(): void {
  clearTimeout(noteTimer)
  noteTimer = setTimeout(saveNote, NOTE_SAVE_DELAY_MS)
}

function saveNote(): void {
  clearTimeout(noteTimer)
  noteTimer = undefined
  if (item.value && note.value.trim() !== savedNote.trim()) {
    savedNote = note.value
    void update({ description: note.value })
  }
}

function leaveNote(): void {
  noteFocused.value = false
  saveNote()
}

function toggleDone(event: Event): void {
  void update({ completed: (event.target as HTMLInputElement).checked })
}

async function saveSchedule(changes: DueChanges): Promise<void> {
  const current = item.value
  if (!current) {
    return
  }
  scheduleOpen.value = false
  // Only what changed, so a partner's change to the rest stays
  const itemChanges: Parameters<typeof taskItemsStore.updateItem>[2] = {}
  if (
    changes.due !== current.due ||
    changes.showWithoutTime !== current.showWithoutTime
  ) {
    itemChanges.due = changes.due
    itemChanges.showWithoutTime = changes.showWithoutTime
  }
  // Without a due date the repeat goes with it
  if (changes.due !== null && repeatChanged(current, changes)) {
    itemChanges.recurrenceRules = changes.recurrenceRules
    itemChanges.repeatFrom = changes.repeatFrom
  }
  try {
    if (Object.keys(itemChanges).length > 0) {
      await taskItemsStore.updateItem(listId(), props.itemId, itemChanges)
    }
    await taskAlertsStore.setAlert(
      taskList.value!.workspaceId,
      listId(),
      props.itemId,
      changes.alertOffset
    )
  } catch {
    // error shown via store
  }
}

function repeatChanged(current: PoolTaskItem, changes: DueChanges): boolean {
  const rulesChanged = !sameRule(
    changes.recurrenceRules?.[0],
    current.recurrenceRules?.[0]
  )
  if (changes.recurrenceRules === null) {
    return rulesChanged
  } else {
    return rulesChanged || changes.repeatFrom !== current.repeatFrom
  }
}

function pickAssignee(userId: string | null): void {
  assigneeOpen.value = false
  if (userId !== item.value?.assigneeUserId) {
    void update({ assigneeUserId: userId })
  }
}

function remove(): void {
  deletingHere = true
  void undoableDelete({
    objectType: 'taskItem',
    objectId: props.itemId,
    message: 'Item deleted',
    apiPath: `/task-lists/${listId()}/items/${props.itemId}`,
  })
}

// Typing on a wide screen; on a phone, reading first, without the keyboard
onMounted(async () => {
  await nextTick()
  if (window.matchMedia?.('(min-width: 1024px)').matches) {
    titleInput.value?.focus()
  } else {
    sheet.value?.focus()
  }
})

// Closing with a note half-typed still keeps it
onBeforeUnmount(() => {
  if (noteTimer !== undefined) {
    saveNote()
  }
})
</script>

<template>
  <section
    v-if="item"
    ref="sheet"
    role="dialog"
    aria-modal="false"
    :aria-labelledby="titleId"
    tabindex="-1"
    data-testid="task-sheet"
    class="bg-surface lg:border-line-faint fixed inset-0 z-50 flex flex-col overflow-y-auto focus:outline-none lg:inset-y-auto lg:top-16 lg:right-0 lg:bottom-0 lg:left-auto lg:z-30 lg:w-[26rem] lg:border-l lg:shadow-xl"
    @keydown.escape.stop="emit('close')"
  >
    <header
      class="border-line-faint bg-surface sticky top-0 flex min-h-14 items-center gap-2 border-b px-2 lg:px-4"
    >
      <IconButton label="Close" class="lg:hidden" @click="emit('close')">
        <ChevronLeftIcon class="size-6" aria-hidden="true" />
      </IconButton>
      <span class="text-ink-muted min-w-0 flex-1 truncate text-sm">{{
        taskList?.name
      }}</span>
      <IconButton label="Close" class="max-lg:hidden" @click="emit('close')">
        <XMarkIcon class="size-5" aria-hidden="true" />
      </IconButton>
    </header>

    <div class="flex-1 space-y-6 px-4 py-5">
      <div class="flex items-start gap-3">
        <label class="-m-1 mt-0.5 shrink-0 cursor-pointer p-1">
          <input
            type="checkbox"
            data-testid="task-sheet-done"
            :checked="!!item.completedAt"
            :aria-label="`Mark ${item.content} complete`"
            class="size-6 cursor-pointer accent-rose-500"
            @change="toggleDone"
          />
        </label>
        <div class="min-w-0 flex-1">
          <label :for="titleId" class="sr-only">Title</label>
          <input
            :id="titleId"
            ref="titleInput"
            v-model="title"
            type="text"
            data-testid="task-sheet-title"
            :maxlength="TEXT_LIMITS.shortText"
            class="text-ink focus:outline-focus -mx-1 w-full rounded px-1 text-lg font-semibold focus:outline-2"
            :class="{ 'text-ink-muted line-through': item.completedAt }"
            @keydown.enter.prevent="saveTitle"
            @blur="saveTitle"
          />
        </div>
      </div>

      <div>
        <label :for="noteId" class="text-label text-ink block">Note</label>
        <textarea
          :id="noteId"
          v-model="note"
          data-testid="task-sheet-note"
          rows="3"
          :maxlength="TEXT_LIMITS.longText"
          placeholder="Add a note"
          class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus mt-2 block [field-sizing:content] min-h-24 w-full resize-none rounded-md px-3 py-2 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2"
          @input="noteChanged"
          @focus="noteFocused = true"
          @blur="leaveNote"
        />
        <ul v-if="noteLinks.length > 0" class="mt-2 space-y-1">
          <li v-for="link in noteLinks" :key="link">
            <a
              :href="link"
              target="_blank"
              rel="noopener noreferrer"
              class="text-ink-secondary hover:text-ink block truncate text-sm underline underline-offset-2"
              >{{ link }}</a
            >
          </li>
        </ul>
      </div>

      <div>
        <h3 class="text-label text-ink">Schedule</h3>
        <TaskScheduleForm
          v-if="scheduleOpen"
          class="mt-2"
          :item="item"
          :alert-offset="alertOffset"
          @save="saveSchedule"
          @cancel="scheduleOpen = false"
        />
        <button
          v-else
          type="button"
          data-testid="task-sheet-schedule"
          class="hover:bg-surface-sunken text-ink -mx-2 mt-1 flex min-h-[44px] w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left text-base"
          @click="scheduleOpen = true"
        >
          <CalendarIcon
            class="text-ink-muted size-5 shrink-0"
            aria-hidden="true"
          />
          <span class="min-w-0 truncate">{{ scheduleSummary }}</span>
          <BellIcon
            v-if="alertOffset"
            class="text-ink-muted size-4 shrink-0"
            aria-label="Reminder set"
          />
          <ArrowPathIcon
            v-if="repeats"
            class="text-ink-muted size-4 shrink-0"
            :aria-label="repeats"
          />
        </button>
      </div>

      <div>
        <h3 class="text-label text-ink">Assigned to</h3>
        <TaskAssigneeChooser
          v-if="assigneeOpen"
          class="mt-2"
          :assignee-user-id="item.assigneeUserId"
          @pick="pickAssignee"
        />
        <button
          v-else
          type="button"
          data-testid="task-sheet-assignee"
          class="hover:bg-surface-sunken text-ink -mx-2 mt-1 flex min-h-[44px] w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left text-base"
          @click="assigneeOpen = true"
        >
          <UserIcon class="text-ink-muted size-5 shrink-0" aria-hidden="true" />
          <span
            class="min-w-0 truncate"
            :class="{ 'text-ink-muted': !item.assigneeUserId }"
            >{{ assigneeName }}</span
          >
        </button>
      </div>
    </div>

    <footer
      class="border-line-faint flex items-end justify-between gap-4 border-t px-4 py-4"
    >
      <ul class="text-ink-muted space-y-0.5 text-sm">
        <li v-for="line in meta" :key="line">{{ line }}</li>
      </ul>
      <TextButton variant="danger" class="shrink-0" @click="remove"
        >Delete</TextButton
      >
    </footer>
  </section>
</template>
