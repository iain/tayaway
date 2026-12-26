<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { CheckCircleIcon, XCircleIcon } from '@heroicons/vue/24/solid'
import {
  UserIcon,
  UserPlusIcon,
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from '@heroicons/vue/24/outline'
import { useAttendancesStore } from '@/stores/attendances'
import { useGuestsStore } from '@/stores/guests'
import { useNotificationsStore } from '@/stores/notifications'
import RsvpActionsMenu from '@/components/events/RsvpActionsMenu.vue'
import { useObjectPoolStore } from '@/stores/objectPool'
import type {
  HydratedAttendance,
  HydratedEvent,
} from '@/composables/useHydratedEvent'
import { useEditor } from '@/composables/useEditor'
import { useCalendar } from '@/composables/useCalendar'
import AlertBox from '@/components/common/AlertBox.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import BaseModal from '@/components/common/BaseModal.vue'
import AppButton from '@/components/common/AppButton.vue'
import TextButton from '@/components/common/TextButton.vue'
import IconButton from '@/components/common/IconButton.vue'
import EditorError from '@/components/form/EditorError.vue'
import FormInput from '@/components/form/FormInput.vue'
import FormSelect from '@/components/form/FormSelect.vue'
import CalendarMonth from '@/components/calendar/CalendarMonth.vue'
import { attendanceDates, countDays, enumerateDates } from '@/utils/event'

const props = defineProps<{
  event: HydratedEvent
  currentUserId: string | null
}>()

const attendancesStore = useAttendancesStore()
const guestsStore = useGuestsStore()
const notifications = useNotificationsStore()
const pool = useObjectPoolStore()
const { formatDateDisplay } = useCalendar()

function filedByLabel(attendance: HydratedAttendance) {
  const filer = attendance.createdByUserId
  if (filer == null || filer === attendance.userId) return null
  const m = pool.findBy('member', 'userId', filer)
  return m?.name || m?.email || 'Unknown'
}

function memberName(userId: string): string {
  const m = pool.findBy('member', 'userId', userId)
  return m?.name || m?.email || 'Unknown'
}

// --- Attendance rows, resolved via the hydrated attendee ---

const memberRows = computed(() =>
  props.event.attendances.filter((a) => !a.attendee.isGuest)
)
const guestRows = computed(() =>
  props.event.attendances.filter((a) => a.attendee.isGuest)
)

const going = computed(() =>
  memberRows.value.filter((a) => a.status === 'going')
)
const goingGuests = computed(() =>
  guestRows.value.filter((a) => a.status === 'going')
)
// A date reset parks guest rows at pending too. Members reappear under "No
// Response" on their own; guests would silently vanish from the section
// unless listed there as well, with their host left to remember them.
const pendingGuests = computed(() =>
  guestRows.value.filter((a) => a.status === 'pending')
)
const declined = computed(() =>
  memberRows.value.filter((a) => a.status === 'declined')
)

// "No response" has two forms (doc/attendances.md): no row at all, or a row
// reverted to pending by a date reset. Both land here.
const noResponse = computed(() => {
  if (!props.event.workspace) return []
  const answered = new Set(
    memberRows.value.filter((a) => a.status !== 'pending').map((a) => a.userId)
  )
  return props.event.workspace.members.filter((m) => !answered.has(m.userId))
})

const currentUserAttendance = computed(() => {
  if (!props.currentUserId) return undefined
  return memberRows.value.find((a) => a.userId === props.currentUserId)
})

const eventDays = computed(() =>
  props.event.startDate && props.event.endDate
    ? enumerateDates(props.event.startDate, props.event.endDate)
    : []
)

function daysFor(attendance: HydratedAttendance): string[] {
  if (!props.event.startDate || !props.event.endDate) return []
  return attendanceDates(attendance, props.event.startDate, props.event.endDate)
}

function isPartialDays(attendance: HydratedAttendance): boolean {
  return (
    attendance.days != null &&
    daysFor(attendance).length < eventDays.value.length
  )
}

function attendanceSummary(attendance: HydratedAttendance): string {
  return daysFor(attendance)
    .map((d) => formatDateDisplay(d))
    .join(', ')
}

// --- Attend / decline ---

// Whose decline got blocked, and by what. The discriminated union prevents a
// member named "self" from colliding with the self-decline sentinel.
type DeclineBlocked =
  | { type: 'self'; reason: 'expenses' | 'guests' }
  | { type: 'other'; name: string; reason: 'expenses' | 'guests' }
const declineBlocked = ref<DeclineBlocked | null>(null)

function userHasExpensesFor(userId: string): boolean {
  return pool
    .getAll('expense')
    .some((e) => e.eventId === props.event.id && e.userId === userId)
}

function userHostsGoingGuests(userId: string): boolean {
  return goingGuests.value.some((a) => a.hostUserId === userId)
}

async function handleAttend(): Promise<void> {
  try {
    await attendancesStore.submitMemberAttendance(props.event.id, 'going')
  } catch {
    // Error handled by store
  }
}

async function handleDecline(): Promise<void> {
  if (props.currentUserId == null) return
  await setStatusFor(props.currentUserId, 'declined')
}

async function setStatusFor(
  userId: string,
  status: 'going' | 'declined'
): Promise<void> {
  if (status === 'declined') {
    const reason = userHasExpensesFor(userId)
      ? ('expenses' as const)
      : userHostsGoingGuests(userId)
        ? ('guests' as const)
        : null
    if (reason) {
      declineBlocked.value =
        userId === props.currentUserId
          ? { type: 'self', reason }
          : { type: 'other', name: memberName(userId), reason }
      return
    }
  }
  try {
    await attendancesStore.submitMemberAttendance(props.event.id, status, {
      onBehalfOfUserId: userId === props.currentUserId ? undefined : userId,
    })
  } catch {
    // Error handled by store
  }
}

type RsvpActionKind =
  'attend' | 'decline' | 'set-dates' | 'change-dates' | 'rename'

interface RsvpAction {
  kind: RsvpActionKind
  label: string
  danger?: boolean
}

function actionsFor(attendance: HydratedAttendance | null): RsvpAction[] {
  if (attendance == null || attendance.status === 'pending') {
    return [
      { kind: 'attend', label: 'Mark as attending' },
      { kind: 'decline', label: 'Mark as not attending', danger: true },
    ]
  }
  if (attendance.status === 'going') {
    return [
      attendance.days != null
        ? { kind: 'change-dates', label: 'Change days' }
        : { kind: 'set-dates', label: 'Choose days' },
      { kind: 'decline', label: 'Mark as not attending', danger: true },
    ]
  }
  return [{ kind: 'attend', label: 'Mark as attending' }]
}

function handlePick(userId: string, kind: RsvpActionKind): void {
  if (kind === 'attend') void setStatusFor(userId, 'going')
  else if (kind === 'decline') void setStatusFor(userId, 'declined')
  else openDayPicker(userId)
}

// --- Member day picker (self and on-behalf flows) ---

const showDayPicker = ref(false)
const selectedDaySet = ref<Set<string>>(new Set())
const selectedDays = computed(() => [...selectedDaySet.value].sort())
// Subject of the day picker. `null` means current user; set to another user
// id when a member edits someone else's attendance.
const dayPickerUserId = ref<string | null>(null)
// Their answer when the picker opened, which it keeps showing
const dayPickerSeen = shallowRef<HydratedAttendance>()
let dayPickerOpenings = 0

// Calendar navigation — start on the month of the event start date
const calYear = ref(new Date().getFullYear())
const calMonth = ref(new Date().getMonth())

function navigateToEventStart(): void {
  if (props.event.startDate) {
    const [y, m] = props.event.startDate.split('-').map(Number) as [
      number,
      number,
    ]
    calYear.value = y
    calMonth.value = m - 1
  }
}

function findAttendanceFor(userId: string) {
  return memberRows.value.find((a) => a.userId === userId)
}

function openDayPicker(forUserId?: string): void {
  const targetUserId = forUserId ?? props.currentUserId ?? null
  dayPickerUserId.value =
    targetUserId === props.currentUserId ? null : targetUserId
  const attendance =
    targetUserId == null ? undefined : findAttendanceFor(targetUserId)
  // Preset to their current days; a whole-event or new attendance starts
  // with every day selected.
  const preset =
    attendance && attendance.status === 'going'
      ? daysFor(attendance)
      : eventDays.value
  selectedDaySet.value = new Set(preset)
  dayPickerSeen.value = attendance
  dayPickerOpenings++
  navigateToEventStart()
  showDayPicker.value = true
}

function toggleDay(dateString: string): void {
  const next = new Set(selectedDaySet.value)
  if (next.has(dateString)) next.delete(dateString)
  else next.add(dateString)
  selectedDaySet.value = next
}

// Shift-click range: add every day between the two clicks (inclusive).
function selectDayRange(from: string, to: string): void {
  const [start, end] = from <= to ? [from, to] : [to, from]
  const next = new Set(selectedDaySet.value)
  for (const d of enumerateDates(start, end)) next.add(d)
  selectedDaySet.value = next
}

function selectWholeEvent(): void {
  selectedDaySet.value = new Set(eventDays.value)
}

function navigatePrev(): void {
  if (calMonth.value === 0) {
    calMonth.value = 11
    calYear.value--
  } else {
    calMonth.value--
  }
}

function navigateNext(): void {
  if (calMonth.value === 11) {
    calMonth.value = 0
    calYear.value++
  } else {
    calMonth.value++
  }
}

const daySelectionText = computed(() => {
  const n = selectedDaySet.value.size
  const total = eventDays.value.length
  if (n === 0) return 'Pick at least one day'
  if (n === total) return `Whole event (${total} days)`
  return `${n} of ${total} days`
})

const canSaveDays = computed(() => selectedDaySet.value.size > 0)

const dayPickerTitle = computed(() =>
  dayPickerUserId.value == null
    ? 'Your attendance days'
    : `Attendance days for ${memberName(dayPickerUserId.value)}`
)

async function handleSaveDays(): Promise<void> {
  const days = selectedDays.value
  if (days.length === 0) return
  // Selecting every day is just "the whole event" — send null so it's
  // stored canonically, matching the server's normalization.
  const isWholeEvent = days.length === eventDays.value.length
  const opening = dayPickerOpenings
  try {
    await attendancesStore.submitMemberAttendance(props.event.id, 'going', {
      days: isWholeEvent ? null : days,
      onBehalfOfUserId: dayPickerUserId.value ?? undefined,
      seen: dayPickerSeen.value,
    })
    if (opening === dayPickerOpenings) {
      showDayPicker.value = false
    }
  } catch {
    // Error handled by store
  }
}

// --- Guests: add / change days / rename / remove ---

interface GuestModalState {
  /** The attendance as it was when opened, when changing an existing one. */
  seen: HydratedAttendance | null
  /** Existing workspace guest, either picked or behind `seen`. */
  guestId: string | null
  name: string
  /** The member hosting (and billed for) the guest; '' = not picked yet. */
  hostUserId: string
  days: Set<string>
  /** Which opening of the window this is. */
  opening: number
  saving: boolean
  /** What someone else's change did to a field, until it's changed here. */
  notices: { guest?: string; host?: string; days?: string }
}
const guestModal = ref<GuestModalState | null>(null)
let guestModalOpenings = 0

// The days chosen so far are for the old dates, and every answer is cleared
watch(
  [() => props.event.startDate, () => props.event.endDate],
  (_dates, [oldStart, oldEnd]) => {
    showDayPicker.value = false
    if (guestModal.value?.seen) {
      guestModal.value = null
    } else if (guestModal.value) {
      moveGuestDays(guestModal.value, oldStart, oldEnd)
    }
  }
)

function moveGuestDays(
  modal: GuestModalState,
  oldStart: string | null,
  oldEnd: string | null
): void {
  const wasWholeEvent =
    oldStart && oldEnd && modal.days.size === countDays(oldStart, oldEnd)
  const remaining = eventDays.value.filter((day) => modal.days.has(day))
  const next = { ...modal }
  if (wasWholeEvent || remaining.length === 0) {
    next.days = new Set(eventDays.value)
  } else {
    next.days = new Set(remaining)
  }
  if (!wasWholeEvent && remaining.length < modal.days.size) {
    next.notices = {
      ...modal.notices,
      days: "The event's dates changed, so check the days.",
    }
  }
  guestModal.value = next
  if (!eventDays.value.some(isInShownMonth)) {
    navigateToEventStart()
  }
}

function isInShownMonth(day: string): boolean {
  const [year, month] = day.split('-').map(Number)
  return year === calYear.value && month === calMonth.value + 1
}

watch(
  () => props.event.attendances,
  () => {
    closeDayPickerIfOffEvent()
    if (guestModal.value?.seen && isOffEvent(guestModal.value.seen)) {
      notifications.showInfo(`${guestModal.value.name} is no longer attending.`)
      guestModal.value = null
    }
    if (guestNameEditor.isOpen && renaming.value) {
      followRenamedGuest(renaming.value)
    }
  }
)

function followRenamedGuest(seen: HydratedAttendance): void {
  if (isOffEvent(seen)) {
    notifications.showInfo(`${seen.attendee.name} is no longer attending.`)
    guestNameEditor.cancel()
  } else {
    renaming.value = currentAttendance(seen) ?? seen
  }
}

// Saving changed days would put someone who declined back on the event
function closeDayPickerIfOffEvent(): void {
  const seen = dayPickerSeen.value
  if (showDayPicker.value && seen && isOffEvent(seen)) {
    showDayPicker.value = false
    notifications.showInfo(
      `${noLongerAttending(seen.userId, seen.attendee.name)}.`
    )
  }
}

function noLongerAttending(userId: string | null, name: string): string {
  if (userId === props.currentUserId) {
    return 'You are no longer attending'
  } else {
    return `${name} is no longer attending`
  }
}

function isOffEvent(seen: HydratedAttendance): boolean {
  const current = currentAttendance(seen)
  return current === undefined || current.status === 'declined'
}

function currentAttendance(
  seen: HydratedAttendance
): HydratedAttendance | undefined {
  return props.event.attendances.find(
    (a) => a.userId === seen.userId && a.guestId === seen.guestId
  )
}

// Hosts to offer: every workspace member, with decliners kept visible but
// unpickable — the server refuses a going guest under an absent host.
const hostOptions = computed(() =>
  (props.event.workspace?.members ?? [])
    .map((m) => ({
      userId: m.userId,
      name: m.name || m.email || 'Unknown',
      declined: memberRows.value.some(
        (a) => a.userId === m.userId && a.status === 'declined'
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
)

function hostOptionLabel(option: {
  userId: string
  name: string
  declined: boolean
}): string {
  const notes = [
    ...(option.userId === props.currentUserId ? ['you'] : []),
    ...(option.declined ? ['not attending'] : []),
  ]
  return notes.length > 0 ? `${option.name} (${notes.join(', ')})` : option.name
}

// FormSelect options: decliners stay listed but unpickable; an unpicked
// host (declined actor) leads with a disabled placeholder.
const hostSelectOptions = computed(() => {
  const options = hostOptions.value.map((option) => ({
    value: option.userId,
    label: hostOptionLabel(option),
    disabled: option.declined,
  }))
  if (guestModal.value?.hostUserId === '') {
    options.unshift({ value: '', label: 'Pick a member', disabled: true })
  }
  return options
})

const hostSelectLabel = computed(() =>
  guestModal.value?.name
    ? `Whose guest is ${guestModal.value.name}?`
    : 'Whose guest are they?'
)

const activeGuestIds = computed(
  () =>
    new Set(
      guestRows.value
        .filter((a) => a.status !== 'declined')
        .map((a) => a.guestId)
    )
)

// Existing guests to offer before creating a new one: the workspace's
// guests minus anyone already on this event (going, or pending in the No
// Response list where they're re-confirmed instead). Placeholders stay
// hidden until renamed (doc/attendances.md).
const pickableGuests = computed(() =>
  pool
    .getAll('guest')
    .filter(
      (g) =>
        g.workspaceId === props.event.workspaceId &&
        !g.placeholder &&
        !activeGuestIds.value.has(g.id)
    )
    .sort((a, b) => a.name.localeCompare(b.name))
)

watch([pickableGuests, hostOptions], dropStaleGuestChoices)

// A save shows its own change before the answer, so that one doesn't count
function dropStaleGuestChoices(): void {
  const modal = guestModal.value
  if (modal && !modal.seen && !modal.saving) {
    const next = { ...modal, notices: { ...modal.notices } }
    const { guestId } = modal
    if (guestId && !pickableGuests.value.some((g) => g.id === guestId)) {
      next.guestId = null
      next.name = ''
      if (activeGuestIds.value.has(guestId)) {
        next.notices.guest = `${modal.name} is already on this event.`
      } else {
        next.notices.guest = `${modal.name} was removed from your guests.`
      }
    }
    const host = hostOptions.value.find((h) => h.userId === modal.hostUserId)
    if (host?.declined) {
      next.hostUserId = ''
      next.notices.host = `${noLongerAttending(host.userId, host.name)}, so choose another host.`
    }
    guestModal.value = next
  }
}

function openAddGuest(): void {
  guestModalOpenings++
  // A declined actor can't host — leave the host unpicked so they must
  // choose an attending member instead of hitting the server guard.
  const actorDeclined = currentUserAttendance.value?.status === 'declined'
  guestModal.value = {
    seen: null,
    guestId: null,
    name: '',
    hostUserId: actorDeclined ? '' : (props.currentUserId ?? ''),
    days: new Set(eventDays.value),
    opening: guestModalOpenings,
    saving: false,
    notices: {},
  }
  navigateToEventStart()
}

function openGuestDays(attendance: HydratedAttendance): void {
  guestModalOpenings++
  // A non-going row covers no days, so re-confirming a pending guest
  // starts from the whole event, like a fresh add.
  const current = daysFor(attendance)
  guestModal.value = {
    seen: attendance,
    guestId: attendance.guestId,
    name: attendance.attendee.name,
    hostUserId: attendance.hostUserId ?? '',
    days: new Set(current.length > 0 ? current : eventDays.value),
    opening: guestModalOpenings,
    saving: false,
    notices: {},
  }
  navigateToEventStart()
}

function changeGuest(guestId: string | null, name: string): void {
  if (!guestModal.value) return
  const notices = { ...guestModal.value.notices, guest: undefined }
  guestModal.value = { ...guestModal.value, guestId, name, notices }
}

function changeHost(hostUserId: string): void {
  if (!guestModal.value) return
  const notices = { ...guestModal.value.notices, host: undefined }
  guestModal.value = { ...guestModal.value, hostUserId, notices }
}

function changeGuestDays(days: Set<string>): void {
  if (!guestModal.value) return
  const notices = { ...guestModal.value.notices, days: undefined }
  guestModal.value = { ...guestModal.value, days, notices }
}

function toggleGuestDay(dateString: string): void {
  if (!guestModal.value) return
  const next = new Set(guestModal.value.days)
  if (next.has(dateString)) next.delete(dateString)
  else next.add(dateString)
  changeGuestDays(next)
}

function selectGuestDayRange(from: string, to: string): void {
  if (!guestModal.value) return
  const [start, end] = from <= to ? [from, to] : [to, from]
  const next = new Set(guestModal.value.days)
  for (const d of enumerateDates(start, end)) next.add(d)
  changeGuestDays(next)
}

const guestNotice = computed(() => {
  const { guest, host, days } = guestModal.value?.notices ?? {}
  return [guest, host, days].filter(Boolean).join(' ')
})

const guestModalTitle = computed(() =>
  guestModal.value?.seen ? `Days for ${guestModal.value.name}` : 'Add a guest'
)

const canSaveGuest = computed(() => {
  const modal = guestModal.value
  if (!modal || modal.saving) return false
  if (modal.days.size === 0 || modal.hostUserId === '') return false
  return modal.guestId != null || modal.name.trim().length > 0
})

async function handleSaveGuest(): Promise<void> {
  const modal = guestModal.value
  if (!modal || !canSaveGuest.value) return
  const sorted = [...modal.days].sort()
  const days = sorted.length === eventDays.value.length ? null : sorted
  guestModal.value = { ...modal, saving: true }
  try {
    await attendancesStore.upsertGuestAttendance(
      props.event.id,
      props.event.workspaceId,
      modal.guestId
        ? {
            guestId: modal.guestId,
            days,
            hostUserId: modal.hostUserId,
            seen: modal.seen ?? undefined,
          }
        : { name: modal.name.trim(), days, hostUserId: modal.hostUserId }
    )
    if (guestModal.value?.opening === modal.opening) {
      guestModal.value = null
    }
  } catch {
    // Error handled by store
    if (guestModal.value?.opening === modal.opening) {
      guestModal.value = { ...guestModal.value, saving: false }
      dropStaleGuestChoices()
    }
  }
}

async function handleRemoveGuest(
  attendance: HydratedAttendance
): Promise<void> {
  try {
    await attendancesStore.removeGuest(props.event.id, attendance.id)
  } catch {
    // Error handled by store
  }
}

// The guest being renamed, as they are now
const renaming = shallowRef<HydratedAttendance | null>(null)
const renamedGuest = computed(() => renaming.value?.attendee.guest)
const guestNameEditor = useEditor({
  values: () => ({
    name: renamedGuest.value?.name ?? '',
    placeholder: renamedGuest.value?.placeholder ?? false,
  }),
  tidy: ({ name, placeholder }) => ({ name: name.trim(), placeholder }),
  save: async ({ name }, seen) => {
    const guest = renamedGuest.value
    if (guest) {
      await guestsStore.renameGuest(guest.workspaceId, guest.id, name!, seen)
    }
  },
})

function openRenameGuest(attendance: HydratedAttendance): void {
  if (attendance.attendee.guest) {
    guestNameEditor.cancel()
    renaming.value = attendance
    guestNameEditor.open()
  }
}

async function handleRenameGuest(): Promise<void> {
  if (guestNameEditor.draft.placeholder) {
    // Saving a placeholder's name as it is makes them a real guest
    await guestNameEditor.send({ name: guestNameEditor.draft.name.trim() })
  } else {
    await guestNameEditor.save()
  }
}

function handleGuestPick(
  attendance: HydratedAttendance,
  kind: RsvpActionKind
): void {
  if (kind === 'change-dates' || kind === 'set-dates') openGuestDays(attendance)
  else if (kind === 'rename') openRenameGuest(attendance)
  else if (kind === 'decline') void handleRemoveGuest(attendance)
}

function guestActions(attendance: HydratedAttendance): RsvpAction[] {
  return [
    attendance.days != null
      ? { kind: 'change-dates', label: 'Change days' }
      : { kind: 'set-dates', label: 'Choose days' },
    { kind: 'rename', label: 'Rename guest' },
    { kind: 'decline', label: 'Remove from event', danger: true },
  ]
}

function guestOfLabel(attendance: HydratedAttendance): string {
  const host = attendance.attendee.hostMember
  return `guest of ${host?.name || host?.email || 'Unknown'}`
}
</script>

<template>
  <section data-testid="rsvp-section">
    <BaseCard padded>
      <!-- Current user response toggle -->
      <div class="mb-6">
        <p class="text-ink mb-2 text-sm font-medium">Your response</p>

        <div class="flex gap-2">
          <button
            type="button"
            data-testid="rsvp-attend"
            :aria-pressed="
              currentUserAttendance?.status === 'going' ? 'true' : 'false'
            "
            class="focus-visible:outline-focus inline-flex cursor-pointer items-center gap-2 rounded-md px-4 py-2 text-sm font-semibold shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
            :class="
              currentUserAttendance?.status === 'going'
                ? 'bg-green-800 text-white'
                : 'bg-btn-secondary-fill text-btn-secondary-ink hover:bg-btn-secondary-fill-hover'
            "
            @click="handleAttend"
          >
            <CheckCircleIcon class="size-4" aria-hidden="true" />
            Attending
          </button>
          <button
            type="button"
            data-testid="rsvp-decline"
            :aria-pressed="
              currentUserAttendance?.status === 'declined' ? 'true' : 'false'
            "
            class="focus-visible:outline-focus inline-flex cursor-pointer items-center gap-2 rounded-md px-4 py-2 text-sm font-semibold shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
            :class="
              currentUserAttendance?.status === 'declined'
                ? 'bg-red-600 text-white'
                : 'bg-btn-secondary-fill text-btn-secondary-ink hover:bg-btn-secondary-fill-hover'
            "
            @click="handleDecline"
          >
            <XCircleIcon class="size-4" aria-hidden="true" />
            Not Attending
          </button>
        </div>

        <!-- Partial attendance + guest entry points. Adding a guest doesn't
             require having answered yourself — the host picker in the modal
             covers filing a guest for someone else. -->
        <div class="mt-4">
          <div
            v-if="
              currentUserAttendance?.status === 'going' &&
              isPartialDays(currentUserAttendance)
            "
            class="text-ink-muted mb-2 flex items-start gap-1.5 text-sm"
            data-testid="rsvp-attendance-days"
          >
            <CalendarDaysIcon class="mt-0.5 size-4 shrink-0" />
            <span>
              {{ attendanceSummary(currentUserAttendance) }}
              <span class="text-ink-muted">(partial)</span>
            </span>
          </div>
          <div class="flex items-center gap-4">
            <TextButton
              v-if="currentUserAttendance?.status === 'going' && !showDayPicker"
              data-testid="rsvp-change-dates"
              @click="openDayPicker()"
            >
              {{
                currentUserAttendance?.days != null
                  ? 'Change days'
                  : 'Choose days'
              }}
            </TextButton>
            <TextButton data-testid="rsvp-add-guest" @click="openAddGuest">
              <span class="inline-flex items-center gap-1">
                <UserPlusIcon class="size-4" aria-hidden="true" />
                Add a guest
              </span>
            </TextButton>
          </div>
        </div>
      </div>

      <!-- Day picker modal — shared by self and on-behalf flows -->
      <BaseModal
        :open="showDayPicker"
        :title="dayPickerTitle"
        size="sm"
        @close="showDayPicker = false"
      >
        <!-- v-if so the closed picker doesn't keep a second calendar in the
             DOM competing with the guest modal's. -->
        <template v-if="showDayPicker">
          <div class="text-ink-muted mb-4 text-sm">
            Tap the days you'll be here, or shift-click for a range.
            {{ daySelectionText }}.
          </div>

          <div class="mb-4 flex items-center justify-between">
            <IconButton label="Previous month" @click="navigatePrev">
              <ChevronLeftIcon class="size-5" />
            </IconButton>
            <IconButton label="Next month" @click="navigateNext">
              <ChevronRightIcon class="size-5" />
            </IconButton>
          </div>

          <CalendarMonth
            :year="calYear"
            :month="calMonth"
            :selected-start="null"
            :selected-end="null"
            :hover-date="null"
            :selected-dates="selectedDays"
            :min-date="event.startDate ?? undefined"
            :max-date="event.endDate ?? undefined"
            @select="toggleDay"
            @select-range="selectDayRange"
          />

          <div class="mt-6 flex items-center justify-between">
            <div>
              <TextButton variant="secondary" @click="selectWholeEvent">
                Whole event
              </TextButton>
            </div>
            <div class="flex items-center gap-3">
              <TextButton variant="secondary" @click="showDayPicker = false">
                Cancel
              </TextButton>
              <AppButton :disabled="!canSaveDays" @click="handleSaveDays">
                Save
              </AppButton>
            </div>
          </div>
        </template>
      </BaseModal>

      <!-- Guest modal — add a new/existing guest, or change a guest's days -->
      <BaseModal
        :open="guestModal !== null"
        :title="guestModalTitle"
        size="sm"
        @close="guestModal = null"
      >
        <template v-if="guestModal">
          <AlertBox
            v-if="guestNotice"
            class="mb-4"
            data-testid="guest-notice"
            variant="warning"
          >
            {{ guestNotice }}
          </AlertBox>

          <template v-if="guestModal.seen === null">
            <div v-if="pickableGuests.length > 0" class="mb-4">
              <p class="text-ink-muted mb-2 text-sm">
                Someone who's been along before?
              </p>
              <ul
                class="flex flex-wrap gap-2"
                data-testid="guest-picker-existing"
              >
                <li v-for="guest in pickableGuests" :key="guest.id">
                  <button
                    type="button"
                    class="focus-visible:outline-focus cursor-pointer rounded-full px-3 py-1 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
                    :class="
                      guestModal.guestId === guest.id
                        ? 'bg-green-800 text-white'
                        : 'bg-btn-secondary-fill text-btn-secondary-ink hover:bg-btn-secondary-fill-hover'
                    "
                    @click="changeGuest(guest.id, guest.name)"
                  >
                    {{ guest.name }}
                  </button>
                </li>
              </ul>
            </div>

            <div v-if="guestModal.guestId === null" class="mb-4">
              <FormInput
                id="guest-name"
                data-testid="guest-name-input"
                :label="
                  pickableGuests.length > 0 ? 'Or add someone new' : 'Name'
                "
                :model-value="guestModal.name"
                placeholder="Guest's name"
                :maxlength="255"
                @update:model-value="changeGuest(null, $event)"
              />
            </div>
          </template>

          <div v-if="hostOptions.length > 0" class="mb-4">
            <FormSelect
              id="guest-host"
              data-testid="guest-host-select"
              :label="hostSelectLabel"
              :model-value="guestModal.hostUserId"
              :options="hostSelectOptions"
              @update:model-value="changeHost($event)"
            />
          </div>

          <div class="text-ink-muted mb-4 text-sm">
            Which days
            {{ guestModal.name ? `is ${guestModal.name}` : 'are they' }}
            coming along?
          </div>

          <div class="mb-4 flex items-center justify-between">
            <IconButton label="Previous month" @click="navigatePrev">
              <ChevronLeftIcon class="size-5" />
            </IconButton>
            <IconButton label="Next month" @click="navigateNext">
              <ChevronRightIcon class="size-5" />
            </IconButton>
          </div>

          <!-- Remounted with other dates, as a range can't start on an old day -->
          <CalendarMonth
            :key="`${event.startDate} ${event.endDate}`"
            :year="calYear"
            :month="calMonth"
            :selected-start="null"
            :selected-end="null"
            :hover-date="null"
            :selected-dates="[...guestModal.days].sort()"
            :min-date="event.startDate ?? undefined"
            :max-date="event.endDate ?? undefined"
            @select="toggleGuestDay"
            @select-range="selectGuestDayRange"
          />

          <div class="mt-6 flex items-center justify-end gap-3">
            <TextButton variant="secondary" @click="guestModal = null">
              Cancel
            </TextButton>
            <AppButton
              data-testid="guest-save"
              :disabled="!canSaveGuest"
              @click="handleSaveGuest"
            >
              Save
            </AppButton>
          </div>
        </template>
      </BaseModal>

      <!-- Rename guest modal -->
      <BaseModal
        :open="guestNameEditor.isOpen"
        title="Rename guest"
        size="sm"
        :prevent-close="guestNameEditor.saving"
        @close="guestNameEditor.cancel()"
      >
        <template v-if="guestNameEditor.isOpen">
          <FormInput
            id="guest-rename"
            v-model="guestNameEditor.draft.name"
            data-testid="guest-rename-input"
            label="Name"
            :maxlength="255"
            :disabled="guestNameEditor.saving"
          />
          <EditorError :message="guestNameEditor.error" />
          <div class="mt-6 flex items-center justify-end gap-3">
            <TextButton
              variant="secondary"
              :disabled="guestNameEditor.saving"
              @click="guestNameEditor.cancel()"
            >
              Cancel
            </TextButton>
            <AppButton
              data-testid="guest-rename-save"
              :disabled="guestNameEditor.draft.name.trim().length === 0"
              :loading="guestNameEditor.saving"
              @click="handleRenameGuest"
            >
              Save
            </AppButton>
          </div>
        </template>
      </BaseModal>

      <!-- Attendee lists -->
      <div class="space-y-4">
        <!-- Attending -->
        <div v-if="going.length > 0 || goingGuests.length > 0">
          <h3 class="text-state-success-ink mb-2 text-sm font-medium">
            Attending ({{ going.length + goingGuests.length }})
          </h3>
          <ul class="space-y-2">
            <li
              v-for="attendance in going"
              :key="attendance.id"
              class="bg-state-success-fill flex items-center gap-3 rounded-md px-3 py-2"
            >
              <div
                class="flex size-8 items-center justify-center rounded-full bg-green-200 dark:bg-green-800"
              >
                <CheckCircleIcon class="text-state-success-ink size-4" />
              </div>
              <div class="min-w-0 flex-1">
                <span class="text-ink">
                  {{ attendance.attendee.name }}
                  <span
                    v-if="attendance.userId === currentUserId"
                    class="text-state-success-ink text-sm"
                  >
                    (you)
                  </span>
                  <span
                    v-if="filedByLabel(attendance)"
                    class="text-ink-muted text-sm"
                    data-testid="rsvp-filed-by"
                  >
                    (RSVP'd by {{ filedByLabel(attendance) }})
                  </span>
                </span>
                <p
                  v-if="isPartialDays(attendance)"
                  class="text-ink-muted text-xs"
                >
                  {{ attendanceSummary(attendance) }}
                </p>
              </div>
              <RsvpActionsMenu
                v-if="attendance.userId !== currentUserId"
                :menu-label="`Manage RSVP for ${attendance.attendee.name}`"
                :actions="actionsFor(attendance)"
                @pick="handlePick(attendance.userId!, $event)"
              />
            </li>

            <!-- Going guests ride the attending list, attributed to their host -->
            <li
              v-for="attendance in goingGuests"
              :key="attendance.id"
              data-testid="attendance-guest-row"
              class="bg-state-success-fill flex items-center gap-3 rounded-md px-3 py-2"
            >
              <div
                class="flex size-8 items-center justify-center rounded-full bg-green-200 dark:bg-green-800"
              >
                <UserPlusIcon class="text-state-success-ink size-4" />
              </div>
              <div class="min-w-0 flex-1">
                <span class="text-ink">
                  {{ attendance.attendee.name }}
                  <span class="text-ink-muted text-sm">
                    ({{ guestOfLabel(attendance) }})
                  </span>
                </span>
                <p
                  v-if="isPartialDays(attendance)"
                  class="text-ink-muted text-xs"
                >
                  {{ attendanceSummary(attendance) }}
                </p>
              </div>
              <RsvpActionsMenu
                :menu-label="`Manage guest ${attendance.attendee.name}`"
                :actions="guestActions(attendance)"
                @pick="handleGuestPick(attendance, $event)"
              />
            </li>
          </ul>
        </div>

        <!-- Not attending -->
        <div v-if="declined.length > 0">
          <h3 class="text-state-danger-ink mb-2 text-sm font-medium">
            Not Attending ({{ declined.length }})
          </h3>
          <ul class="space-y-2">
            <li
              v-for="attendance in declined"
              :key="attendance.id"
              class="bg-state-danger-fill flex items-center gap-3 rounded-md px-3 py-2"
            >
              <div
                class="flex size-8 items-center justify-center rounded-full bg-red-200 dark:bg-red-800"
              >
                <XCircleIcon class="text-state-danger-ink size-4" />
              </div>
              <span class="text-ink min-w-0 flex-1">
                {{ attendance.attendee.name }}
                <span
                  v-if="attendance.userId === currentUserId"
                  class="text-state-danger-ink text-sm"
                >
                  (you)
                </span>
                <span
                  v-if="filedByLabel(attendance)"
                  class="text-ink-muted text-sm"
                  data-testid="rsvp-filed-by"
                >
                  (RSVP'd by {{ filedByLabel(attendance) }})
                </span>
              </span>
              <RsvpActionsMenu
                v-if="attendance.userId !== currentUserId"
                :menu-label="`Manage RSVP for ${attendance.attendee.name}`"
                :actions="actionsFor(attendance)"
                @pick="handlePick(attendance.userId!, $event)"
              />
            </li>
          </ul>
        </div>

        <!-- No response -->
        <div v-if="noResponse.length > 0 || pendingGuests.length > 0">
          <h3 class="text-ink-muted mb-2 text-sm font-medium">
            No Response ({{ noResponse.length + pendingGuests.length }})
          </h3>
          <ul class="space-y-2">
            <li
              v-for="member in noResponse"
              :key="member.id"
              class="bg-surface-sunken flex items-center gap-3 rounded-md px-3 py-2"
            >
              <div
                class="bg-line flex size-8 items-center justify-center rounded-full"
              >
                <UserIcon class="text-ink-muted size-4" />
              </div>
              <span class="text-ink min-w-0 flex-1">
                {{ member.name || member.email || 'Unknown' }}
                <span
                  v-if="member.userId === currentUserId"
                  class="text-sm text-amber-600 dark:text-amber-400"
                >
                  (you)
                </span>
              </span>
              <RsvpActionsMenu
                v-if="member.userId !== currentUserId"
                :menu-label="`Manage RSVP for ${member.name ?? 'member'}`"
                :actions="actionsFor(findAttendanceFor(member.userId) ?? null)"
                @pick="handlePick(member.userId, $event)"
              />
            </li>

            <!-- Guests parked at pending by a date reset, waiting for their
                 host to re-confirm their days (or remove them) -->
            <li
              v-for="attendance in pendingGuests"
              :key="attendance.id"
              data-testid="pending-guest-row"
              class="bg-surface-sunken flex items-center gap-3 rounded-md px-3 py-2"
            >
              <div
                class="bg-line flex size-8 items-center justify-center rounded-full"
              >
                <UserPlusIcon class="text-ink-muted size-4" />
              </div>
              <span class="text-ink min-w-0 flex-1">
                {{ attendance.attendee.name }}
                <span class="text-ink-muted text-sm">
                  ({{ guestOfLabel(attendance) }})
                </span>
              </span>
              <RsvpActionsMenu
                :menu-label="`Manage guest ${attendance.attendee.name}`"
                :actions="guestActions(attendance)"
                @pick="handleGuestPick(attendance, $event)"
              />
            </li>
          </ul>
        </div>

        <!-- Summary -->
        <p v-if="event.attendances.length > 0" class="text-ink-muted text-sm">
          {{ going.length }} attending<span v-if="goingGuests.length > 0">
            (+{{ goingGuests.length }}
            {{ goingGuests.length === 1 ? 'guest' : 'guests' }})</span
          >, {{ declined.length }} not attending,
          {{ noResponse.length + pendingGuests.length }} pending
        </p>
      </div>

      <BaseModal
        :open="declineBlocked !== null"
        title="Cannot decline"
        size="sm"
        @close="declineBlocked = null"
      >
        <p class="text-ink-muted text-sm">
          <template
            v-if="
              declineBlocked?.type === 'self' &&
              declineBlocked.reason === 'expenses'
            "
          >
            You have expenses on this event. Delete your expenses before
            changing your RSVP to not attending.
          </template>
          <template
            v-else-if="
              declineBlocked?.type === 'self' &&
              declineBlocked.reason === 'guests'
            "
          >
            You have guests going on this event. Remove your guests first, then
            decline.
          </template>
          <template
            v-else-if="
              declineBlocked?.type === 'other' &&
              declineBlocked.reason === 'expenses'
            "
          >
            {{ declineBlocked.name }} has expenses on this event. Delete those
            expenses before marking them as not attending.
          </template>
          <template v-else-if="declineBlocked?.type === 'other'">
            {{ declineBlocked.name }} has guests going on this event. Remove
            their guests first, then mark them as not attending.
          </template>
        </p>
        <div class="mt-6 flex justify-end gap-3">
          <TextButton variant="secondary" @click="declineBlocked = null">
            Cancel
          </TextButton>
          <AppButton
            v-if="declineBlocked?.reason === 'expenses'"
            :to="`/events/${event.id}/expenses`"
            autofocus
            @click="declineBlocked = null"
          >
            Go to Expenses
          </AppButton>
        </div>
      </BaseModal>
    </BaseCard>
  </section>
</template>
