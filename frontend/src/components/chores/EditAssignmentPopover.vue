<script setup lang="ts">
import { computed, ref } from 'vue'
import { useChoreRostersStore } from '@/stores/choreRosters'
import { useEditor } from '@/composables/useEditor'
import PushPinIcon from '@/components/icons/PushPinIcon.vue'
import AnchoredPopover from '@/components/common/AnchoredPopover.vue'
import type { PoolChoreAssignment, PoolEvent, PoolMember } from '@/types/pool'
import type { HydratedAttendance } from '@/composables/useHydratedEvent'
import {
  assignableAttendancesOn,
  assignmentPerson,
  holderAttendanceId,
} from '@/utils/chores'
import { TEXT_LIMITS } from '@/constants/limits'
import TextButton from '@/components/common/TextButton.vue'
import EditorError from '@/components/form/EditorError.vue'
import AppButton from '@/components/common/AppButton.vue'

const props = defineProps<{
  assignment: PoolChoreAssignment
  anchorEl: HTMLElement
  rosterId: string
  attendanceMap: Map<string, HydratedAttendance>
  // Legacy fallback for rows written before the attendance link existed.
  memberMap: Map<string, PoolMember>
  assignments: PoolChoreAssignment[]
  attendances: HydratedAttendance[]
  event: PoolEvent
}>()

const emit = defineEmits<{
  close: []
}>()

const choreRostersStore = useChoreRostersStore()
const noteEditor = useEditor({
  values: () => ({ note: props.assignment.note ?? '' }),
  tidy: ({ note }) => ({ note: note.trim() }),
  save: ({ note }, seen) =>
    choreRostersStore.updateAssignment(
      props.rosterId,
      props.assignment.id,
      { note: note || null },
      seen
    ),
})
noteEditor.open()
const showReassign = ref(false)

const holderName = computed(
  () =>
    assignmentPerson(props.assignment, props.attendanceMap, props.memberMap)
      .name
)

// Who could take this slot over: attending that day, not the current holder,
// not already on this same chore-day. Reassigning (rather than remove +
// re-add) keeps the note and pin intact.
const reassignCandidates = computed(() => {
  const byUser = new Map<string, string>()
  for (const a of props.attendances) {
    if (a.userId) byUser.set(a.userId, a.id)
  }
  const slotMates = new Set(
    props.assignments
      .filter(
        (a) =>
          a.choreId === props.assignment.choreId &&
          a.date === props.assignment.date
      )
      .map((a) => holderAttendanceId(a, byUser))
  )

  return assignableAttendancesOn(
    props.assignment.date,
    props.attendances,
    props.event
  )
    .filter((a) => !slotMates.has(a.id))
    .sort(
      (a, b) =>
        Number(a.attendee.isGuest) - Number(b.attendee.isGuest) ||
        a.attendee.name.localeCompare(b.attendee.name)
    )
})

function candidateLabel(attendance: HydratedAttendance): string {
  return attendance.attendee.isGuest
    ? `${attendance.attendee.name} (guest)`
    : attendance.attendee.name
}

const error = ref<string | null>(null)
const updating = ref(false)
const busy = computed(() => updating.value || noteEditor.saving)

// Apart from the note, so each is saved even when the other is refused
async function updateWithNote(
  changes: Parameters<typeof choreRostersStore.updateAssignment>[2]
) {
  error.value = null
  updating.value = true
  const [, updated] = await Promise.allSettled([
    noteEditor.save(),
    choreRostersStore.updateAssignment(
      props.rosterId,
      props.assignment.id,
      changes,
      props.assignment
    ),
  ])
  updating.value = false
  if (updated.status === 'fulfilled') {
    closeWhenNoteIsSaved()
  } else {
    error.value = "Couldn't save. Try again."
    noteEditor.open()
  }
}

function closeWhenNoteIsSaved() {
  if (!noteEditor.isOpen) {
    emit('close')
  }
}

async function handleReassign(attendance: HydratedAttendance) {
  await updateWithNote({
    attendanceId: attendance.id,
    userId: attendance.attendee.member?.userId ?? null,
  })
}

async function handleSaveNote() {
  error.value = null
  await noteEditor.save()
  closeWhenNoteIsSaved()
}

async function handleTogglePin() {
  await updateWithNote({ pinned: !props.assignment.pinned })
}

async function handleRemove() {
  // First, as it's gone at once, which would look like someone else's doing
  emit('close')
  await choreRostersStore.deleteAssignment(props.rosterId, props.assignment.id)
}
</script>

<template>
  <AnchoredPopover
    :anchor-el="anchorEl"
    :aria-label="`Edit ${holderName}'s assignment`"
    @close="emit('close')"
  >
    <div class="mb-2 flex items-center justify-between">
      <p class="text-ink-muted text-xs font-medium">
        {{ holderName }}
      </p>
      <button
        type="button"
        class="focus-visible:outline-focus cursor-pointer rounded p-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
        :class="
          assignment.pinned
            ? 'text-state-warning-ink hover:bg-state-warning-fill'
            : 'text-ink-muted hover:bg-surface-sunken hover:text-ink'
        "
        :title="assignment.pinned ? 'Unpin' : 'Pin'"
        :disabled="busy"
        @click="handleTogglePin"
      >
        <PushPinIcon class="size-3.5" />
      </button>
    </div>

    <input
      v-model="noteEditor.draft.note"
      :disabled="busy"
      type="text"
      placeholder="Note (optional)"
      aria-label="Note (optional)"
      :maxlength="TEXT_LIMITS.shortText"
      class="bg-surface-sunken text-ink outline-line placeholder:text-ink-placeholder focus:outline-focus mb-3 block w-full rounded-md px-2 py-1 text-base outline-1 -outline-offset-1 focus:outline-2 focus:outline-offset-2 sm:text-sm"
      @keydown.enter="handleSaveNote"
    />
    <EditorError :message="noteEditor.error ?? error" class="mb-3" />

    <button
      type="button"
      aria-label="Reassign"
      :aria-expanded="showReassign"
      class="text-ink-muted focus-visible:outline-focus hover:text-ink mb-3 block w-full cursor-pointer rounded text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
      @click="showReassign = !showReassign"
    >
      Reassign to…
    </button>

    <div v-if="showReassign" class="mb-3 max-h-40 overflow-y-auto">
      <button
        v-for="attendance in reassignCandidates"
        :key="attendance.id"
        type="button"
        :aria-label="`Reassign to ${candidateLabel(attendance)}`"
        :disabled="busy"
        class="text-ink focus-visible:outline-focus hover:bg-surface-sunken block w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
        @click="handleReassign(attendance)"
      >
        {{ candidateLabel(attendance) }}
      </button>
      <p
        v-if="reassignCandidates.length === 0"
        class="text-ink-muted py-2 text-center text-xs"
      >
        No one else is around that day
      </p>
    </div>

    <div class="flex items-center justify-between">
      <TextButton variant="danger" :disabled="busy" @click="handleRemove">
        Remove
      </TextButton>
      <AppButton size="sm" :loading="busy" @click="handleSaveNote">
        Save
      </AppButton>
    </div>
  </AnchoredPopover>
</template>
