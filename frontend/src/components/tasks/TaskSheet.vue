<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowTopRightOnSquareIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  TrashIcon,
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
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useWorkspaceStore } from '@/stores/workspace'
import { useSyncStatusStore } from '@/stores/syncStatus'
import {
  ChangeNotStoredError,
  useCommandQueueStore,
} from '@/stores/commandQueue'
import { useLocale } from '@/composables/useLocale'
import { getMemberName } from '@/utils/member'
import { TEXT_LIMITS } from '@/constants/limits'
import { taskItemMeta } from './taskItemMeta'
import {
  useRetryRejection,
  isSuperseded,
} from '@/composables/useRetryRejection'
import type { PoolTaskItem } from '@/types/pool'
import type { Rejection } from '@/api/commandDb'

// Where the sheet starts: on its title, or on the sheet itself, for paging
// through tasks from the keyboard
export type TaskSheetSection = 'sheet'

// One place for everything about a task (doc/tasks/task-sheet-and-planned.md):
// its title, note, schedule and assignee. A panel beside the lists on a wide
// screen, the whole screen on a phone. Not modal: the lists stay usable.
const props = defineProps<{
  itemId: string
  section?: TaskSheetSection | null
}>()

const emit = defineEmits<{
  close: []
  // Ticked as on its row, so the list keeps track of what it ticked
  toggle: [item: PoolTaskItem]
  showInList: []
  // Deleted through its list, as with Backspace, so Undo can bring you back
  delete: [item: PoolTaskItem]
}>()

const NOTE_SAVE_DELAY_MS = 800

const pool = useObjectPoolStore()
const taskItemsStore = useTaskItemsStore()
const taskAlertsStore = useTaskAlertsStore()
const authStore = useAuthStore()
const notifications = useNotificationsStore()
const syncStatus = useSyncStatusStore()
const commandQueue = useCommandQueueStore()
const { locale } = useLocale()

const item = computed(() => pool.get('taskItem', props.itemId))
const taskList = computed(() => {
  if (item.value) {
    return pool.get('taskList', item.value.taskListId)
  } else {
    return undefined
  }
})

const sheet = ref<HTMLElement | null>(null)
const titleInput = ref<HTMLTextAreaElement | null>(null)
const title = ref(item.value?.content ?? '')
// What the title was last saved as here, or last synced as: the store may
// not show a save yet when the field loses focus right after it
let savedTitle = title.value
// What the title was when you started typing in it; until then the field
// follows the task
let titleSeen: string | null = null
const note = ref(item.value?.description ?? '')
// Like savedTitle and titleSeen, for the note
let savedNote = note.value
let noteSeen: string | null = null
const assigneeOpen = ref(false)
const assigneeToggle = ref<HTMLButtonElement | null>(null)
const assigneeList = ref<HTMLElement | null>(null)
const titleRow = ref<HTMLElement | null>(null)
// The title shows in the header once it has scrolled out of view
const titleOutOfView = ref(false)
let titleObserver: IntersectionObserver | undefined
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
      if (titleSeen === null) {
        title.value = content
      }
    }
  }
)
watch(
  () => item.value?.description,
  (description) => {
    savedNote = description ?? ''
    if (noteSeen === null) {
      note.value = savedNote
    }
  }
)

// Gone from under the sheet: deleted here, by a partner, or with its list, or
// you lost access to its workspace. A delete made on this device and a lost
// workspace each have their own toast.
const listIdOnOpen = item.value?.taskListId
const workspaceStore = useWorkspaceStore()
const workspaceId = computed(() => taskList.value?.workspaceId)
watch([item, workspaceId], ([current], [before, lastWorkspaceId]) => {
  if (before && !current) {
    const wentWithWorkspace =
      lastWorkspaceId !== undefined && isOutOfReach(lastWorkspaceId)
    if (!wentWithWorkspace && !deletingHere && !deletedOnThisDevice()) {
      sayWhoDeletedIt()
    }
    emit('close')
  }
})

// Lost, or made here and not known to the server yet: what's in that one
// leaves on connecting, until the server has it
function isOutOfReach(id: string): boolean {
  return !workspaceStore.isYours(id) || pool.isTemp(id)
}

function sayWhoDeletedIt(): void {
  const deleter = syncStatus.objectState('taskItem', props.itemId).changedBy
  if (deleter && deleter !== authStore.currentUserId) {
    notifications.showInfo(`${getMemberName(deleter, pool)} deleted this task.`)
  } else {
    notifications.showInfo('This task was deleted.')
  }
}

// The delete of the task, or of its list, waits in the queue
function deletedOnThisDevice(): boolean {
  const paths = [
    `/task-lists/${listIdOnOpen}/items/${props.itemId}`,
    `/task-lists/${listIdOnOpen}`,
  ]
  return commandQueue.pendingList.some(
    (command) => command.method === 'DELETE' && paths.includes(command.path)
  )
}

const alertOffset = computed(
  () => taskAlertsStore.alertFor(props.itemId)?.trigger.offset ?? null
)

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

// Saving happens as you go, so the sheet says where it stands: only once
// something has changed here, not for a task merely opened
const changedHere = ref(false)
// What this device couldn't store is still in its field
const titleNotStored = ref(false)
const noteNotStored = ref(false)
const status = computed(() => {
  const state = syncStatus.objectState('taskItem', props.itemId)
  if (failure.value || titleNotStored.value || noteNotStored.value) {
    return 'Couldn’t save'
  } else if (!changedHere.value) {
    return ''
  } else if (state.pending && syncStatus.connection === 'offline') {
    return 'Saved here, will sync when online'
  } else if (state.pending) {
    return 'Saving…'
  } else {
    return 'Saved'
  }
})

// A change of this task the server turned down: which part and why, so it
// can be sent again or put away. Not once that part has been changed since.
// Named by the request's fields, which every rejection keeps.
const PART_NAMES: Record<string, string> = {
  content: 'title',
  description: 'note',
  due: 'date',
  show_without_time: 'date',
  recurrence_rules: 'repeat',
  repeat_from: 'repeat',
  assignee_user_id: 'assignee',
  completed: 'tick',
}
const { retry } = useRetryRejection()

// The banner goes with its buttons, so the keyboard stays in the sheet
function retryFailure(rejection: Rejection): void {
  changedHere.value = true
  sheet.value?.focus()
  void retry(rejection)
}

function dismissFailure(rejection: Rejection): void {
  sheet.value?.focus()
  void commandQueue.acknowledgeRejection(rejection.id)
}
const failure = computed(() => {
  const reminderPath = `/items/${props.itemId}/alert`
  const ours = commandQueue.rejections.filter((rejection) => {
    const ofTask =
      rejection.objectType === 'taskItem' && rejection.objectId === props.itemId
    const ofReminder = rejection.path.endsWith(reminderPath)
    return (ofTask || ofReminder) && !isSuperseded(rejection)
  })
  const latest = ours[ours.length - 1]
  if (latest) {
    let part: string | undefined
    if (latest.path.endsWith(reminderPath)) {
      part = 'reminder'
    } else {
      const fields = Object.keys((latest.body ?? {}) as object)
      part = fields.map((field) => PART_NAMES[field]).find(Boolean)
    }
    return {
      rejection: latest,
      text: `Your ${part ?? 'change'} wasn’t saved: ${latest.reason}`,
      // Only a change that comes back here if it fails again
      retryable: latest.changes !== undefined,
    }
  } else {
    return null
  }
})

// Links in a note open from here: a text box can't make them clickable.
// The note shows the whole address, so a link is named by its site and
// page, and by its query too where that's what tells two links apart.
const noteLinks = computed(() => {
  const found = note.value.match(/https?:\/\/[^\s<>"]+/g) ?? []
  const links = [...new Set(found.map(withoutTrailingPunctuation))]
  const shortLabels = links.map((href) => linkLabel(href, false))
  return links.map((href, index) => {
    const short = shortLabels[index]!
    const shared = shortLabels.filter((label) => label === short).length > 1
    return { href, label: linkLabel(href, shared) }
  })
})

// As typed, without the scheme or the www, and with %-escapes read back
function linkLabel(href: string, withQuery: boolean): string {
  const address = href.replace(/^https?:\/\//, '').replace(/^www\./, '')
  if (withQuery) {
    return readable(address)
  } else {
    const page = address.split(/[?#]/)[0]!.replace(/\/$/, '')
    return readable(page)
  }
}

function readable(text: string): string {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}

// A sentence's full stop or closing bracket isn't part of the link it ends,
// but a bracket the link opened is
function withoutTrailingPunctuation(link: string): string {
  const trimmed = link.replace(/[.,;:!?]+$/, '')
  if (trimmed.endsWith(')') && !trimmed.includes('(')) {
    return withoutTrailingPunctuation(trimmed.slice(0, -1))
  } else {
    return trimmed
  }
}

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

// Tells whether this device could store the change. One the server refused was
// stored too: the banner shows it, and can send it again.
async function save(change: () => Promise<unknown>): Promise<boolean> {
  changedHere.value = true
  try {
    await change()
  } catch (error) {
    if (error instanceof ChangeNotStoredError) {
      // Nothing to call saved
      changedHere.value = false
      return false
    }
  }
  return true
}

function update(
  changes: Parameters<typeof taskItemsStore.updateItem>[2],
  seen?: PoolTaskItem
): Promise<boolean> {
  return save(() =>
    taskItemsStore.updateItem(listId(), props.itemId, changes, seen)
  )
}

function saveTitle(): void {
  const content = title.value.trim()
  if (!item.value) {
    return
  }
  titleNotStored.value = false
  if (titleSeen !== null && content && content !== titleSeen.trim()) {
    const seen = { ...item.value, content: titleSeen }
    savedTitle = content
    void sendTitle(content, seen)
  } else {
    title.value = savedTitle
  }
  titleSeen = null
}

// What couldn't be stored is still being edited, so leaving the field or
// closing the sheet saves it again, as a change to what you saw. A save that
// failed before this one goes further back, so what it saw stays.
async function sendTitle(content: string, seen: PoolTaskItem): Promise<void> {
  const stored = await update({ content }, seen)
  titleNotStored.value = !stored
  if (!stored) {
    savedTitle = item.value?.content ?? ''
    if (titleSeen === null || titleSeen === content) {
      titleSeen = seen.content
    }
  }
}

function titleChanged(): void {
  titleSeen ??= savedTitle
}

function noteChanged(): void {
  noteSeen ??= savedNote
  clearTimeout(noteTimer)
  noteTimer = setTimeout(saveNote, NOTE_SAVE_DELAY_MS)
}

function saveNote(): void {
  clearTimeout(noteTimer)
  noteTimer = undefined
  noteNotStored.value = false
  if (item.value && noteSeen !== null) {
    if (note.value.trim() !== noteSeen.trim()) {
      const seen = { ...item.value, description: noteSeen || null }
      savedNote = note.value
      void sendNote(note.value, seen)
    } else if (savedNote.trim() !== noteSeen.trim()) {
      note.value = savedNote
    }
  }
  noteSeen = null
}

async function sendNote(
  description: string,
  seen: PoolTaskItem
): Promise<void> {
  const stored = await update({ description }, seen)
  noteNotStored.value = !stored
  if (!stored) {
    savedNote = item.value?.description ?? ''
    if (noteSeen === null || noteSeen === description) {
      noteSeen = seen.description ?? ''
    }
  }
}

function toggleDone(): void {
  changedHere.value = true
  emit('toggle', item.value!)
}

async function saveSchedule(
  { alertOffset: offset, ...changes }: DueChanges,
  seen: PoolTaskItem
): Promise<boolean> {
  const current = item.value
  if (!current) {
    return true
  }
  // The task can be gone by the time its reminder is saved
  const list = taskList.value
  const taskListId = current.taskListId
  let undoToast: string | undefined
  if (changes.due === null && current.due !== null) {
    undoToast = offerUndoClear(current, alertOffset.value)
  }
  const stored = await save(async () => {
    if (Object.keys(changes).length > 0) {
      await taskItemsStore.updateItem(taskListId, props.itemId, changes, seen)
    }
    if (offset !== undefined && offset !== alertOffset.value) {
      await taskAlertsStore.setAlert(
        list!.workspaceId,
        taskListId,
        props.itemId,
        offset
      )
    }
  })
  if (!stored && undoToast && item.value?.due) {
    notifications.dismiss(undoToast)
  }
  return stored
}

// Clearing takes the time, reminder and repeat with it, and a custom repeat
// is work to set up again. The toast outlives the sheet, so the undo works
// from what it captured rather than from the sheet.
function offerUndoClear(before: PoolTaskItem, offset: string | null): string {
  const workspaceId = taskList.value!.workspaceId
  const taskListId = before.taskListId
  const itemId = before.id
  return notifications.showInfo('Date cleared', {
    actionLabel: 'Undo',
    duration: 10_000,
    action: () => {
      void taskItemsStore
        .updateItem(taskListId, itemId, {
          due: before.due,
          showWithoutTime: before.showWithoutTime,
          recurrenceRules: before.recurrenceRules,
          repeatFrom: before.repeatFrom ?? undefined,
        })
        .then(() => {
          if (offset) {
            return taskAlertsStore.setAlert(
              workspaceId,
              taskListId,
              itemId,
              offset
            )
          }
        })
        .catch(() => {
          // error shown via store
        })
    },
  })
}

function pickAssignee(userId: string | null): void {
  foldAssignees()
  if (userId !== item.value?.assigneeUserId) {
    void update({ assigneeUserId: userId })
  }
}

async function toggleAssignees(): Promise<void> {
  if (assigneeOpen.value) {
    assigneeOpen.value = false
  } else {
    assigneeOpen.value = true
    await nextTick()
    focusChosenAssignee()
  }
}

// The list opens on whoever has it, so Tab and Enter start from there
function focusChosenAssignee(): void {
  assigneeList.value
    ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
    ?.focus()
}

function foldAssignees(): void {
  const hadFocus = assigneeList.value?.contains(document.activeElement)
  assigneeOpen.value = false
  if (hadFocus) {
    assigneeToggle.value?.focus()
  }
}

// Escape folds an open list first, then closes the sheet. On the window,
// so it still works when the cursor isn't in the sheet (after a click on
// empty space), but not when it's in another field on the page, which may
// use Escape for itself.
function onEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) {
    return
  }
  const target = event.target
  const inSheet = target instanceof Node && sheet.value?.contains(target)
  const nowhere = target === document.body || target === document
  if (assigneeOpen.value && inSheet) {
    event.preventDefault()
    foldAssignees()
  } else if (inSheet || nowhere) {
    event.preventDefault()
    emit('close')
  }
}

// Filling a phone's screen, the sheet keeps Tab to itself: past its last
// field is what's hidden behind it
function keepTabInside(event: KeyboardEvent): void {
  const wide = window.matchMedia?.('(min-width: 1024px)').matches
  const focusable = [
    ...(sheet.value?.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    ) ?? []),
  ].filter((element) => !element.hasAttribute('disabled'))
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (wide || !first || !last) {
    // The page goes on past it
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function remove(): void {
  deletingHere = true
  emit('delete', item.value!)
}

// Typing on a wide screen; on a phone, reading first, without the keyboard
onMounted(async () => {
  window.addEventListener('keydown', onEscape)
  await nextTick()
  if (titleRow.value && typeof IntersectionObserver !== 'undefined') {
    titleObserver = new IntersectionObserver(
      ([entry]) => {
        titleOutOfView.value = !entry!.isIntersecting
      },
      { root: sheet.value, rootMargin: '-56px 0px 0px 0px' }
    )
    titleObserver.observe(titleRow.value)
  }
  const wide = window.matchMedia?.('(min-width: 1024px)').matches
  if (props.section !== 'sheet' && wide) {
    titleInput.value?.focus()
  } else {
    sheet.value?.focus()
  }
})

// Closing with a title or note half-typed still keeps it: a field taken
// away with the cursor in it isn't left, in every browser
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEscape)
  titleObserver?.disconnect()
  if (titleSeen !== null) {
    saveTitle()
  }
  if (noteSeen !== null) {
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
    class="bg-surface lg:border-line-faint fixed inset-0 top-[var(--storage-notice-height,0px)] z-50 flex flex-col overflow-y-auto focus:outline-none lg:inset-y-auto lg:top-[calc(4rem+var(--storage-notice-height,0px))] lg:right-0 lg:bottom-0 lg:left-auto lg:z-30 lg:w-[26rem] lg:border-l lg:shadow-xl"
    @keydown.tab="keepTabInside"
  >
    <header
      class="border-line-faint bg-surface sticky top-0 flex min-h-14 items-center gap-2 border-b px-2 lg:px-4"
    >
      <IconButton label="Close" class="lg:hidden" @click="emit('close')">
        <ChevronLeftIcon class="size-6" aria-hidden="true" />
      </IconButton>
      <!-- Each part shortens with an ellipsis, so both stay in view -->
      <span class="text-ink-muted flex min-w-0 flex-1 items-center text-sm">
        <template v-if="titleOutOfView">
          <span class="text-ink min-w-0 truncate font-medium">{{
            item.content
          }}</span>
          <span aria-hidden="true" class="shrink-0 px-1">·</span>
        </template>
        <button
          v-if="taskList"
          type="button"
          :aria-label="`Show in ${taskList.name}`"
          class="hover:text-ink focus-visible:outline-focus min-w-0 cursor-pointer truncate rounded-sm underline-offset-2 hover:underline focus-visible:outline-2"
          @click="emit('showInList')"
        >
          {{ taskList.name }}
        </button>
      </span>
      <span
        data-testid="task-sheet-status"
        role="status"
        class="shrink-0 text-sm"
        :class="
          status === 'Couldn’t save'
            ? 'text-state-danger-ink'
            : 'text-ink-muted'
        "
        >{{ status }}</span
      >
      <IconButton label="Close" class="max-lg:hidden" @click="emit('close')">
        <XMarkIcon class="size-5" aria-hidden="true" />
      </IconButton>
    </header>

    <div class="flex-1 space-y-6 px-4 py-5">
      <div
        v-if="failure"
        role="alert"
        data-testid="task-sheet-failure"
        class="bg-state-danger-fill text-state-danger-ink flex items-start gap-3 rounded-md px-3 py-2 text-sm"
      >
        <p class="min-w-0 flex-1 text-pretty">{{ failure.text }}</p>
        <button
          v-if="failure.retryable"
          type="button"
          data-action="retry"
          class="focus-visible:outline-focus -my-3 min-h-11 shrink-0 cursor-pointer font-semibold underline underline-offset-2 focus-visible:outline-2"
          @click="retryFailure(failure.rejection)"
        >
          Retry
        </button>
        <button
          type="button"
          data-action="dismiss"
          class="focus-visible:outline-focus -my-3 min-h-11 shrink-0 cursor-pointer underline underline-offset-2 focus-visible:outline-2"
          @click="dismissFailure(failure.rejection)"
        >
          Dismiss
        </button>
      </div>
      <!-- The checkbox sits by the title's first line, its tap area a full
           44px around it -->
      <div ref="titleRow" class="flex items-start gap-3">
        <span class="flex h-8 shrink-0 items-center">
          <label class="-m-2.5 flex cursor-pointer p-2.5">
            <input
              type="checkbox"
              data-testid="task-sheet-done"
              :checked="!!item.completedAt"
              :aria-label="`Mark ${item.content} complete`"
              class="focus-visible:outline-focus size-6 cursor-pointer accent-rose-500 focus-visible:outline-2 focus-visible:outline-offset-2"
              @change="toggleDone"
            />
          </label>
        </span>
        <div class="min-w-0 flex-1">
          <label :for="titleId" class="sr-only">Title</label>
          <!-- A text box that grows, so a long title shows whole; Enter
               saves rather than starting a line -->
          <textarea
            :id="titleId"
            ref="titleInput"
            v-model="title"
            rows="1"
            data-testid="task-sheet-title"
            :maxlength="TEXT_LIMITS.shortText"
            class="text-ink hover:outline-line focus:outline-focus pointer-coarse:outline-line-faint -mx-1 block [field-sizing:content] w-full resize-none rounded px-1 py-0.5 text-lg font-semibold hover:outline-1 focus:outline-2 pointer-coarse:outline-1"
            :class="{
              'text-ink-muted line-through focus:no-underline':
                item.completedAt,
            }"
            @input="titleChanged"
            @keydown.enter.prevent="saveTitle"
            @blur="saveTitle"
          />
        </div>
      </div>

      <div>
        <h3 class="text-eyebrow text-ink-faint">Assigned to</h3>
        <button
          ref="assigneeToggle"
          type="button"
          data-testid="task-sheet-assignee"
          :aria-label="`Assigned to ${assigneeName}`"
          :aria-expanded="assigneeOpen ? 'true' : 'false'"
          :disabled="!workspaceId"
          class="hover:bg-surface-sunken text-ink focus-visible:outline-focus -mx-2 mt-1 flex min-h-[44px] w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left text-base focus-visible:outline-2"
          @click="toggleAssignees"
        >
          <UserIcon class="text-ink-muted size-5 shrink-0" aria-hidden="true" />
          <span
            class="min-w-0 flex-1 truncate"
            :class="{ 'text-ink-muted': !item.assigneeUserId }"
            >{{ assigneeName }}</span
          >
          <ChevronDownIcon
            class="text-ink-muted size-5 shrink-0 transition-transform"
            :class="{ 'rotate-180': assigneeOpen }"
            aria-hidden="true"
          />
        </button>
        <div v-if="assigneeOpen && workspaceId" ref="assigneeList" class="mt-1">
          <TaskAssigneeChooser
            :workspace-id="workspaceId"
            :assignee-user-id="item.assigneeUserId"
            @pick="pickAssignee"
          />
        </div>
      </div>
      <div>
        <label :for="noteId" class="text-eyebrow text-ink-faint block"
          >Note</label
        >
        <textarea
          :id="noteId"
          v-model="note"
          data-testid="task-sheet-note"
          rows="2"
          :maxlength="TEXT_LIMITS.longText"
          placeholder="Add a note"
          class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus mt-2 block [field-sizing:content] min-h-16 w-full resize-none rounded-md px-3 py-2 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2"
          @input="noteChanged"
          @blur="saveNote"
        />
        <ul v-if="noteLinks.length > 0" class="mt-2 space-y-1">
          <li v-for="link in noteLinks" :key="link.href" class="flex">
            <a
              :href="link.href"
              :title="link.href"
              target="_blank"
              rel="noopener noreferrer"
              class="focus-visible:outline-focus inline-flex min-w-0 items-center gap-1 rounded-sm text-sm text-cyan-700 underline underline-offset-2 hover:text-cyan-800 focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-cyan-400 dark:hover:text-cyan-300"
              ><span class="truncate">{{ link.label }}</span
              ><ArrowTopRightOnSquareIcon
                class="size-3.5 shrink-0"
                aria-hidden="true"
            /></a>
          </li>
        </ul>
      </div>

      <div>
        <h3 class="text-eyebrow text-ink-faint">Schedule</h3>
        <TaskScheduleForm
          class="mt-3"
          :item="item"
          :alert-offset="alertOffset"
          :save="saveSchedule"
        />
      </div>
    </div>

    <footer class="border-line-faint space-y-3 border-t px-4 py-4">
      <ul class="text-ink-muted space-y-0.5 text-sm">
        <li v-for="line in meta" :key="line">{{ line }}</li>
      </ul>
      <!-- Apart from what's said about the task, with a 44px tap area -->
      <div class="pt-2">
        <TextButton
          variant="danger"
          class="-my-3 inline-flex min-h-11 items-center gap-1.5"
          @click="remove"
          ><TrashIcon class="size-4" aria-hidden="true" />Delete
          task</TextButton
        >
      </div>
      <p class="text-ink-muted text-sm max-lg:hidden">
        <kbd class="font-sans">j</kbd> / <kbd class="font-sans">k</kbd> next or
        previous task · <kbd class="font-sans">Esc</kbd> close
      </p>
    </footer>
  </section>
</template>
