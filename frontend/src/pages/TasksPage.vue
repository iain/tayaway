<script setup lang="ts">
import { useCaughtUp } from '@/composables/useCaughtUp'
import { useCollectionReady } from '@/composables/useCollectionReady'
import {
  ref,
  computed,
  watch,
  watchEffect,
  onMounted,
  onUnmounted,
  nextTick,
} from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import {
  ClipboardDocumentListIcon,
  PlusIcon,
  UserIcon,
} from '@heroicons/vue/24/outline'
import { VueDraggable } from 'vue-draggable-plus'
import type { SortableEvent } from 'vue-draggable-plus'
import { useTaskListsStore, useNotificationsStore } from '@/stores'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useWorkspaceStore } from '@/stores/workspace'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useAuthStore } from '@/stores/auth'
import PageHeader from '@/components/common/PageHeader.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import AppButton from '@/components/common/AppButton.vue'
import AlertBox from '@/components/common/AlertBox.vue'
import TaskListCard from '@/components/tasks/TaskListCard.vue'
import TaskSheet from '@/components/tasks/TaskSheet.vue'
import PlannedTasks from '@/components/tasks/PlannedTasks.vue'
import { plannedGroups } from '@/components/tasks/plannedGroups'
import { deviceTimezone } from '@/utils/timezone'
import type { TaskSheetSection } from '@/components/tasks/TaskSheet.vue'
import { groupTaskItems } from '@/components/tasks/groupTaskItems'
import { sortTaskLists } from '@/components/tasks/sortTaskLists'
import { useTaskActions } from '@/composables/useTaskActions'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import { useTaskListPrefs } from '@/composables/useTaskListPrefs'
import { useUndoDelete } from '@/composables/useUndoDelete'
import { TEXT_LIMITS } from '@/constants/limits'
import type { PoolTaskList, PoolTaskItem } from '@/types/pool'

const taskListsStore = useTaskListsStore()
const pool = useObjectPoolStore()
const workspaceStore = useWorkspaceStore()
const { currentWorkspaceId } = storeToRefs(workspaceStore)
const authStore = useAuthStore()
const route = useRoute()
const router = useRouter()

// "Assigned to me" lives in the URL, so it survives a reload and Back
const assignedToMe = computed(() => route.query.assigned === 'me')

function toggleAssignedToMe(): void {
  const query = { ...route.query }
  if (assignedToMe.value) {
    delete query.assigned
  } else {
    query.assigned = 'me'
  }
  // Going Back from the sheet now would take the filter back too
  openedHere.value = false
  void router.replace({ query })
}

// Lists or Planned: in the URL, so a reload keeps it; Tasks opens on Lists
const planned = computed(() => route.query.view === 'planned')
const VIEWS = [
  { key: 'lists', label: 'Lists' },
  { key: 'planned', label: 'Planned' },
] as const

async function showView(view: 'lists' | 'planned'): Promise<void> {
  const query = { ...route.query }
  if (view === 'planned') {
    query.view = 'planned'
  } else {
    delete query.view
  }
  // Going Back from the sheet now would take the view back too
  openedHere.value = false
  await router.replace({ query })
}

// The open task is in the URL too, so a link or a reload opens it again
const openTaskId = computed(() => {
  const id = route.query.task
  if (typeof id === 'string') {
    return id
  } else {
    return null
  }
})
const openTaskSection = ref<TaskSheetSection | null>(null)
// Opening the task already open starts its sheet afresh at the part asked for
const timesOpened = ref(0)
// Opened from a row here, rather than arriving by link: closing goes Back
const openedHere = ref(false)

const openItem = computed(() => {
  if (openTaskId.value) {
    return pool.get('taskItem', openTaskId.value)
  } else {
    return undefined
  }
})

// The sheet starts afresh once the URL names the task, so the one open
// before isn't started again on the way
async function openTask(
  item: PoolTaskItem,
  section: TaskSheetSection | null = null
): Promise<void> {
  openTaskSection.value = section
  const query = { ...route.query, task: item.id }
  if (openTaskId.value) {
    await router.replace({ query })
  } else {
    openedHere.value = true
    await router.push({ query })
  }
  timesOpened.value += 1
}

// A link to a task deleted since, once the server has said what's there:
// the device's cache alone may not have heard of a task made since
const tasksReady = useCollectionReady('taskItem')
const caughtUp = useCaughtUp()
watch(
  [openTaskId, tasksReady, caughtUp],
  () => {
    const known = tasksReady.value && caughtUp.value
    if (openTaskId.value && known && !openItem.value) {
      useNotificationsStore().showInfo('That task isn’t here any more.')
      const query = { ...route.query }
      delete query.task
      openedHere.value = false
      void router.replace({ query })
    }
  },
  { immediate: true }
)

// A task stays in the workspace it's in: switching away closes it. A link
// names the workspace its task is in, and opening it switches there.
watch(currentWorkspaceId, (now, before) => {
  const switchedAway = before !== null && route.query.workspace !== now
  if (openTaskId.value && switchedAway) {
    const query = { ...route.query }
    delete query.task
    openedHere.value = false
    void router.replace({ query })
  }
})

// Through the view it's in, as Space on its row, so a list keeps count of
// it and a ticked task stays in place for a beat
function toggleTask(item: PoolTaskItem): void {
  if (planned.value) {
    plannedView.value?.toggleItem(item)
  } else {
    cardRefs.value[item.taskListId]?.toggleItem(item)
  }
}

async function closeTask(): Promise<void> {
  const itemId = openTaskId.value
  if (openedHere.value) {
    openedHere.value = false
    router.back()
  } else {
    const query = { ...route.query }
    delete query.task
    await router.replace({ query })
  }
  // Back to the row it was opened from, so the keyboard carries on there,
  // or, deleted, to the task now in its place
  if (itemId && pool.get('taskItem', itemId)) {
    highlightedItemId.value = itemId
    await focusRow(itemId)
  } else {
    const items = allItems.value
    const inItsPlace = items[Math.min(lastOpenIndex, items.length - 1)]
    highlightedItemId.value = inItsPlace?.id ?? null
    await focusRow(highlightedItemId.value)
  }
}

const { undoableDelete } = useUndoDelete()

// Undo takes you back to where the delete was made, the row or its sheet,
// as long as you're still there: not once you've gone to another page or
// workspace
let leftPage = false
onUnmounted(() => {
  leftPage = true
})

function deleteTask(item: PoolTaskItem, backToIt: () => void): void {
  const workspaceId = currentWorkspaceId.value
  void undoableDelete({
    objectType: 'taskItem',
    objectId: item.id,
    message: 'Task deleted',
    apiPath: `/task-lists/${item.taskListId}/items/${item.id}`,
    onUndone: () => {
      if (!leftPage && currentWorkspaceId.value === workspaceId) {
        backToIt()
      }
    },
  })
}

async function backOnRow(itemId: string): Promise<void> {
  highlightedItemId.value = itemId
  await focusRow(itemId)
}

function deleteOpenTask(item: PoolTaskItem): void {
  deleteTask(item, () => {
    void openTask(item)
  })
}

// The sheet's list name: beside the lists, the row is brought to you; on a
// phone, the sheet gives way to it. Whatever hides the row opens first.
async function showInList(): Promise<void> {
  const item = openItem.value
  if (!item) return
  const query = { ...route.query }
  delete query.view
  if (!isShown(item)) {
    delete query.assigned
  }
  openedHere.value = false
  await router.replace({ query })
  await nextTick()
  cardRefs.value[item.taskListId]?.reveal(item)
  const wide = window.matchMedia('(min-width: 1024px)').matches
  if (wide) {
    highlightedItemId.value = item.id
    await focusRow(item.id)
  } else {
    await closeTask()
  }
}

// Where the open task was among the tasks, for when it's deleted
let lastOpenIndex = 0

// The keyboard follows the highlight, so Enter and Tab start where j and k
// went
async function focusRow(itemId: string | null): Promise<void> {
  await nextTick()
  if (itemId) {
    const row = document.querySelector<HTMLElement>(
      `[data-item-id="${CSS.escape(itemId)}"]`
    )
    row
      ?.querySelector<HTMLElement>('[data-testid="task-item-open"]')
      ?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
}

const { pendingNewList, resetNewList } = useTaskActions()

const showNewListInput = ref(false)
const newListName = ref('')
const newListInput = ref<HTMLInputElement | null>(null)

watch(pendingNewList, (val) => {
  if (val) {
    resetNewList()
    void openNewListInput()
  }
})

const isSubmitting = ref(false)
const formError = ref<string | null>(null)

// Local sorted list for drag-and-drop (synced from pool)
const taskListsLocal = ref<PoolTaskList[]>([])

watchEffect(() => {
  taskListsLocal.value = sortTaskLists(
    pool
      .getAll('taskList')
      .filter((tl) => tl.workspaceId === currentWorkspaceId.value)
  )
})

// Keyboard navigation
const highlightedItemId = ref<string | null>(null)

// The pointer's highlight goes with the pointer; one j or k moved stays
let highlightedByPointer: string | null = null
function highlightUnderPointer(itemId: string) {
  highlightedItemId.value = itemId
  highlightedByPointer = itemId
}
function pointerLeft(itemId: string) {
  if (highlightedItemId.value === itemId && highlightedByPointer === itemId) {
    highlightedItemId.value = null
  }
  highlightedByPointer = null
}

interface TaskListCardExposed {
  focusInput(): void
  toggleItem(item: PoolTaskItem): void
  reveal(item: PoolTaskItem): void
}
const cardRefs = ref<Record<string, TaskListCardExposed>>({})
const plannedView = ref<InstanceType<typeof PlannedTasks> | null>(null)

function setCardRef(id: string, el: unknown): void {
  if (el) {
    cardRefs.value[id] = el as TaskListCardExposed
  } else {
    delete cardRefs.value[id]
  }
}

// Keyboard nav walks visible rows only, in display order: items inside a
// collapsed list and items aged into a (usually closed) History section are
// skipped, and each list is ordered by the same `groupTaskItems` the cards
// render from, so j/k tracks what's on screen. The cards' transient hold
// state isn't shared here — during the sub-second sink hold, nav order and
// display order may briefly differ, which is fine.
const { isListCollapsed } = useTaskListPrefs()
const { now } = useMinuteTicker()

function isShown(item: PoolTaskItem): boolean {
  if (assignedToMe.value) {
    return item.assigneeUserId === authStore.currentUserId
  } else {
    return true
  }
}

const allItems = computed(() => {
  if (planned.value) {
    return plannedItems.value
  } else {
    return listItems.value
  }
})

// Planned's order, as it shows it
const plannedItems = computed(() => {
  const listIds = new Set(taskListsLocal.value.map((list) => list.id))
  const items = pool
    .getAll('taskItem')
    .filter((item) => listIds.has(item.taskListId) && isShown(item))
  const timeZone = workspaceStore.currentWorkspace?.timezone ?? deviceTimezone()
  return plannedGroups(items, timeZone, now.value).flatMap(
    (group) => group.items
  )
})

const listItems = computed(() => {
  const byList = new Map<string, PoolTaskItem[]>()
  for (const item of pool.getAll('taskItem')) {
    if (isShown(item)) {
      const items = byList.get(item.taskListId)
      if (items) {
        items.push(item)
      } else {
        byList.set(item.taskListId, [item])
      }
    }
  }
  const result: PoolTaskItem[] = []
  for (const list of taskListsLocal.value) {
    if (isListCollapsed(list.id)) continue
    const listItems = byList.get(list.id)
    if (listItems) {
      result.push(...groupTaskItems(listItems, now.value).current)
    }
  }
  return result
})

watch(allItems, (items) => {
  if (
    highlightedItemId.value &&
    !items.find((i) => i.id === highlightedItemId.value)
  ) {
    highlightedItemId.value = null
  }
})

watch([openTaskId, allItems], () => {
  const index = allItems.value.findIndex((item) => item.id === openTaskId.value)
  if (index !== -1) {
    lastOpenIndex = index
  }
})

function isInputActive(): boolean {
  const el = document.activeElement
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  )
}

// A dialog's keys are its own: Space on its button must press it, not
// complete the task highlighted behind it. The task sheet's are routed apart.
function isInDialog(e: KeyboardEvent): boolean {
  return (
    e.target instanceof Element &&
    e.target.closest('dialog, [role="dialog"]') !== null
  )
}

function isInTaskSheet(e: KeyboardEvent): boolean {
  return (
    e.target instanceof Element &&
    e.target.closest('[data-testid="task-sheet"]') !== null
  )
}

async function handleKeydown(e: KeyboardEvent): Promise<void> {
  // Ctrl+K and the like belong to the app and the browser
  const shortcut = e.ctrlKey || e.metaKey || e.altKey
  if (isInputActive() || shortcut) return
  if (isInTaskSheet(e)) {
    stepTaskSheet(e)
  } else if (!isInDialog(e)) {
    await handleListKey(e)
  }
}

// j and k page the open sheet through the tasks, as they move the highlight
function stepTaskSheet(e: KeyboardEvent): void {
  const items = allItems.value
  const idx = items.findIndex((item) => item.id === openTaskId.value)
  let next: PoolTaskItem | undefined
  // A task not in the lists (done, or filtered out) has no next one
  if (idx === -1) {
    next = undefined
  } else if (e.key === 'j') {
    next = items[idx + 1]
  } else if (e.key === 'k' && idx > 0) {
    next = items[idx - 1]
  }
  if (next) {
    e.preventDefault()
    highlightedItemId.value = next.id
    void openTask(next, 'sheet')
  }
}

async function handleListKey(e: KeyboardEvent): Promise<void> {
  const items = allItems.value

  if (e.key === 'j') {
    e.preventDefault()
    if (items.length === 0) return
    if (highlightedItemId.value === null) {
      highlightedItemId.value = items[0]!.id
    } else {
      const idx = items.findIndex((item) => item.id === highlightedItemId.value)
      if (idx < items.length - 1) highlightedItemId.value = items[idx + 1]!.id
    }
    await focusRow(highlightedItemId.value)
  } else if (e.key === 'k') {
    e.preventDefault()
    if (items.length === 0) return
    if (highlightedItemId.value === null) {
      highlightedItemId.value = items[items.length - 1]!.id
    } else {
      const idx = items.findIndex((item) => item.id === highlightedItemId.value)
      if (idx > 0) highlightedItemId.value = items[idx - 1]!.id
    }
    await focusRow(highlightedItemId.value)
  } else if (e.key === ' ') {
    if (highlightedItemId.value === null) return
    e.preventDefault()
    const item = items.find((i) => i.id === highlightedItemId.value)
    if (!item) return
    toggleTask(item)
  } else if (e.key === 'Backspace') {
    if (highlightedItemId.value === null) return
    e.preventDefault()
    const item = items.find((i) => i.id === highlightedItemId.value)
    if (!item) return
    const idx = items.indexOf(item)
    highlightedItemId.value = items[idx + 1]?.id ?? items[idx - 1]?.id ?? null
    deleteTask(item, () => {
      void backOnRow(item.id)
    })
  } else if (e.key === 'Enter') {
    // A focused button or link already does its own thing with Enter
    const onControl =
      e.target instanceof Element && e.target.closest('button, a') !== null
    const item = items.find((i) => i.id === highlightedItemId.value)
    if (item && !onControl) {
      e.preventDefault()
      void openTask(item, 'sheet')
    }
  } else if (e.key === 'i') {
    e.preventDefault()
    // People add in their lists
    if (planned.value) {
      await showView('lists')
      await nextTick()
    }
    if (highlightedItemId.value !== null) {
      const item = items.find((i) => i.id === highlightedItemId.value)
      if (item) {
        cardRefs.value[item.taskListId]?.focusInput()
        return
      }
    }
    const firstList = taskListsLocal.value[0]
    if (firstList) cardRefs.value[firstList.id]?.focusInput()
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown))
onUnmounted(() => window.removeEventListener('keydown', handleKeydown))

async function handleListDragEnd(event: SortableEvent) {
  const newIndex = event.newIndex
  if (newIndex === undefined) return

  const list = taskListsLocal.value
  const movedList = list[newIndex]
  if (!movedList) return

  const before = newIndex > 0 ? (list[newIndex - 1]?.position ?? null) : null
  const after =
    newIndex < list.length - 1 ? (list[newIndex + 1]?.position ?? null) : null

  await taskListsStore.repositionList(movedList.id, before, after)
}

async function openNewListInput(): Promise<void> {
  // A new list is a list: it shows among them
  if (planned.value) {
    await showView('lists')
  }
  formError.value = null
  newListName.value = ''
  showNewListInput.value = true
  await nextTick()
  newListInput.value?.focus()
}

function cancelNewList(): void {
  showNewListInput.value = false
  newListName.value = ''
}

async function handleNewListSubmit(): Promise<void> {
  const name = newListName.value.trim()
  if (!name || isSubmitting.value) return

  formError.value = null
  isSubmitting.value = true

  try {
    const { listId, queued } = await taskListsStore.createTaskList(name)
    newListName.value = ''
    showNewListInput.value = false
    const waiting = useSyncStatusStore().waitingForNetwork
    if (queued && waiting) {
      useNotificationsStore().showInfo(
        'Task list will be created when back online'
      )
    }
    // Focus the new list's item input so the user can immediately add items
    await nextTick()
    cardRefs.value[listId]?.focusInput()
  } catch {
    formError.value = 'Failed to create task list'
  } finally {
    isSubmitting.value = false
  }
}

function handleNewListBlur(): void {
  if (!newListName.value.trim()) {
    cancelNewList()
  }
}

// Not "empty" before the lists have arrived (SYNC-G-205)
const collectionReady = useCollectionReady('taskList')
</script>

<template>
  <!-- On a wide screen the task sheet is a panel on the right: the lists
       make room for it rather than hide under it -->
  <div :class="openItem ? 'lg:pr-[26rem]' : ''">
    <PageHeader
      title="Tasks"
      data-testid="page-title"
      :icon="ClipboardDocumentListIcon"
    >
      <AppButton data-testid="add-task-list-button" @click="openNewListInput">
        <PlusIcon class="size-5" />
        New List
      </AppButton>
    </PageHeader>

    <div
      v-if="taskListsLocal.length > 0"
      class="mb-4 flex flex-wrap items-center gap-3"
    >
      <div
        role="group"
        aria-label="View"
        class="bg-surface-sunken outline-line flex rounded-full p-1 outline-1 -outline-offset-1"
      >
        <button
          v-for="view in VIEWS"
          :key="view.key"
          type="button"
          :aria-pressed="planned === (view.key === 'planned')"
          class="focus-visible:outline-focus min-h-9 cursor-pointer rounded-full px-3 text-sm font-medium focus-visible:outline-2"
          :class="
            planned === (view.key === 'planned')
              ? 'bg-surface text-ink outline-line shadow-sm outline-1 -outline-offset-1'
              : 'text-ink-muted hover:text-ink'
          "
          @click="showView(view.key)"
        >
          {{ view.label }}
        </button>
      </div>
      <button
        type="button"
        :aria-pressed="assignedToMe"
        data-testid="assigned-to-me-toggle"
        class="flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-sm font-medium outline-1 -outline-offset-1"
        :class="
          assignedToMe
            ? 'bg-primary text-primary-ink outline-transparent'
            : 'text-ink outline-line hover:bg-surface-sunken'
        "
        @click="toggleAssignedToMe"
      >
        <UserIcon class="size-4" aria-hidden="true" />
        Assigned to me
      </button>
    </div>

    <AlertBox v-if="formError" class="mb-4">
      {{ formError }}
    </AlertBox>

    <!-- Inline new list input -->
    <div v-if="showNewListInput" class="mb-6" data-testid="new-list-form">
      <form
        class="flex items-center gap-3"
        @submit.prevent="handleNewListSubmit"
      >
        <input
          ref="newListInput"
          v-model="newListName"
          type="text"
          placeholder="List name"
          aria-label="List name"
          data-testid="new-list-name-input"
          :maxlength="TEXT_LIMITS.name"
          class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus min-w-0 flex-1 rounded-md px-3 py-2 text-base font-semibold outline-1 -outline-offset-1 placeholder:font-normal focus:outline-2 focus:outline-offset-2"
          :disabled="isSubmitting"
          @keyup.escape="cancelNewList"
          @blur="handleNewListBlur"
        />
        <AppButton
          type="submit"
          size="sm"
          data-testid="submit-button"
          :disabled="!newListName.trim()"
          :loading="isSubmitting"
          loading-label="Creating..."
        >
          Create
        </AppButton>
      </form>
    </div>

    <p
      v-if="taskListsLocal.length === 0 && !collectionReady"
      class="text-ink-muted text-sm"
      data-testid="task-lists-loading"
    >
      Loading lists…
    </p>

    <EmptyState
      v-else-if="taskListsLocal.length === 0 && !showNewListInput"
      :icon="ClipboardDocumentListIcon"
      heading="No task lists yet"
      description="Create a list to track what needs doing — packing, shopping, or anything your group needs to coordinate."
    >
      <AppButton @click="openNewListInput">
        <PlusIcon class="size-5" />
        New List
      </AppButton>
    </EmptyState>

    <!-- Two columns on desktop, one on mobile. CSS grid (not CSS columns):
         DOM order stays reading/tab order, and collapsing one card never
         reflows items across columns. items-start lets each card size to
         its own content instead of stretching to its row partner. -->
    <PlannedTasks
      v-else-if="taskListsLocal.length > 0 && planned"
      ref="plannedView"
      :assigned-to-me="assignedToMe"
      :highlighted-item-id="highlightedItemId"
      :open-item-id="openTaskId"
      @highlight="highlightUnderPointer"
      @unhighlight="pointerLeft"
      @open="openTask"
    />

    <VueDraggable
      v-else-if="taskListsLocal.length > 0"
      v-model="taskListsLocal"
      class="grid grid-cols-1 items-start gap-6"
      :class="openItem ? 'xl:grid-cols-2' : 'lg:grid-cols-2'"
      handle=".list-drag-handle"
      :animation="150"
      ghost-class="opacity-50"
      @end="handleListDragEnd"
    >
      <TaskListCard
        v-for="taskList in taskListsLocal"
        :key="taskList.id"
        :ref="(el) => setCardRef(taskList.id, el)"
        :task-list="taskList"
        :highlighted-item-id="highlightedItemId"
        :open-item-id="openTaskId"
        :assigned-to-me="assignedToMe"
        @highlight="highlightUnderPointer"
        @unhighlight="pointerLeft"
        @open="openTask"
      />
    </VueDraggable>

    <TaskSheet
      v-if="openTaskId"
      :key="`${openTaskId}:${timesOpened}`"
      :item-id="openTaskId"
      :section="openTaskSection"
      @close="closeTask"
      @toggle="toggleTask"
      @show-in-list="showInList"
      @delete="deleteOpenTask"
    />
  </div>
</template>
