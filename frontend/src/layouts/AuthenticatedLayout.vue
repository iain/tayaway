<script setup lang="ts">
import SyncStatusPanel from '@/components/sync/SyncStatusPanel.vue'
import { useSignOut } from '@/composables/useSignOut'
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter, useRoute } from 'vue-router'
import {
  Disclosure,
  DisclosureButton,
  DisclosurePanel,
  Menu,
  MenuButton,
  MenuItem,
  MenuItems,
} from '@headlessui/vue'
import {
  Bars3Icon,
  XMarkIcon,
  ChevronDownIcon,
  MagnifyingGlassIcon,
  XCircleIcon,
} from '@heroicons/vue/24/outline'
import {
  useAuthStore,
  useWebSocketStore,
  useWorkspaceStore,
  useCommandQueueStore,
} from '@/stores'
import { useObjectPoolStore } from '@/stores/objectPool'
import { useEventLinkStore } from '@/stores/eventLink'
import { useInboxStore } from '@/stores/inbox'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useMinuteTicker } from '@/composables/useMinuteTicker'
import {
  getStaleness,
  staleDays,
  type StalenessLevel,
} from '@/composables/useStaleness'
import TimeAnchor from '@/components/common/TimeAnchor.vue'
import { getInitials } from '@/utils/member'
import { hasArea, isEventsRoute } from '@/utils/workspaceAreas'
import AppAvatar from '@/components/common/AppAvatar.vue'
import CommandPalette from '@/components/common/CommandPalette.vue'
import NotificationBell from '@/components/common/NotificationBell.vue'
import UnreadDot from '@/components/common/UnreadDot.vue'
import EventSubheader from '@/components/events/EventSubheader.vue'
import { useCommandPalette } from '@/composables/useCommandPalette'
import { useEventContextCommands } from '@/composables/useEventContextCommands'
import { useFocusedEvent } from '@/composables/useFocusedEvent'
import { useWorkspacePageLink } from '@/composables/useWorkspacePageLink'
import { isWorkspacePage } from '@/router/workspaceAddress'

useEventContextCommands()

const router = useRouter()
const route = useRoute()
const authStore = useAuthStore()
const wsStore = useWebSocketStore()
const workspaceStore = useWorkspaceStore()
const commandQueueStore = useCommandQueueStore()
const objectPoolStore = useObjectPoolStore()
const { user } = storeToRefs(authStore)
const { state: wsState, hasSynced, appShown } = storeToRefs(wsStore)
const { pendingCount, isProcessing } = storeToRefs(commandQueueStore)

const showConnectionBadge = computed(() => wsState.value !== 'authenticated')

// Escape hatch: never trap the user on the full-page loader. If neither a
// sync nor cached data arrives in time (cold cache + workspace sync failing
// server-side), fall through to the app shell — skeletons and the
// connection badge communicate the state better than an eternal spinner.
const LOADER_TIMEOUT_MS = 15_000
let loaderTimer: ReturnType<typeof setTimeout> | undefined
watch(
  appShown,
  (shown) => {
    clearTimeout(loaderTimer)
    if (!shown) {
      loaderTimer = setTimeout(showAppAnyway, LOADER_TIMEOUT_MS)
    }
  },
  { immediate: true }
)
// While signing out the loader stays, as there's no app to go back to
function showAppAnyway(): void {
  if (authStore.isAuthenticated) {
    appShown.value = true
  }
}
onBeforeUnmount(() => {
  clearTimeout(loaderTimer)
})

const failedCount = computed(() => commandQueueStore.rejections.length)
const stuckCount = computed(
  () => commandQueueStore.pendingList.filter((c) => c.stuck).length
)
const { showPendingPill } = storeToRefs(useSyncStatusStore())
const syncPanelOpen = ref(false)
const { currentWorkspace, otherWorkspaces } = storeToRefs(workspaceStore)
const workspacePageLink = useWorkspacePageLink()
const inboxStore = useInboxStore()
const { unreadCountByOtherWorkspace } = storeToRefs(inboxStore)

// Staleness indicators tick once a minute via the shared minute ticker so
// "fresh" → "stale" → "warning" advances without a page refresh, and so the
// nav agrees with every `<TimeAnchor>` on what "now" means.
const { now } = useMinuteTicker()

// Staleness tier derived locally from the persisted syncedAt + `now`, so it
// advances in-place while the user is offline. Returns null once a live sync
// has arrived (the UI collapses to the connected state then).
const cacheStaleLevel = computed<StalenessLevel | null>(() => {
  if (hasSynced.value) return null
  const since = wsStore.getSyncedAt(workspaceStore.currentWorkspaceId ?? '')
  if (!since) return null
  return getStaleness(since, now.value)
})

// Timestamp the staleness indicator anchors to (ISO string for `<TimeAnchor>`).
const lastSyncedAt = computed<string | null>(() => {
  const since = wsStore.getSyncedAt(workspaceStore.currentWorkspaceId ?? '')
  return since ?? null
})

// Show "Last synced" only when we have stale cached data and are connected
// (the connection badge already shows status when disconnected)
const showLastSynced = computed(
  () =>
    !showConnectionBadge.value &&
    !hasSynced.value &&
    cacheStaleLevel.value === 'stale' &&
    lastSyncedAt.value !== null
)

// Dismissible warning banner for caches a day old or more
const warningBannerDismissed = ref(false)
const showWarningBanner = computed(
  () =>
    !hasSynced.value &&
    cacheStaleLevel.value === 'warning' &&
    !warningBannerDismissed.value
)

const warningBannerDays = computed(() => {
  const since = wsStore.getSyncedAt(workspaceStore.currentWorkspaceId ?? '')
  if (!since) return 1
  return staleDays(since, now.value)
})

const { open: openCommandPalette } = useCommandPalette()

// The palette answers to both Cmd+K and Ctrl+K; the hint shows whichever one
// this keyboard actually has.
const searchShortcut = /Mac|iPhone|iPad/.test(navigator.userAgent)
  ? '⌘K'
  : 'Ctrl K'

const allNavigation = [
  { name: 'Dashboard', href: '/', routeName: 'home' },
  { name: 'Events', href: '/events', routeName: 'events' },
  { name: 'Tasks', href: '/tasks', routeName: 'tasks' },
  { name: 'Settle up', href: '/settle-up', routeName: 'settle-up' },
  { name: 'Members', href: '/members', routeName: 'members' },
]

const eventsOn = computed(() => hasArea(currentWorkspace.value, 'events'))
const tasksOn = computed(() => hasArea(currentWorkspace.value, 'tasks'))

const navigation = computed(() =>
  allNavigation
    .filter((item) => {
      if (isEventsRoute(item.routeName)) {
        return eventsOn.value
      } else if (item.routeName === 'tasks') {
        return tasksOn.value
      } else {
        return true
      }
    })
    .map((item) => ({ ...item, href: navHref(item) }))
)

function navHref(item: { href: string; routeName: string }): string {
  if (isWorkspacePage(item.routeName)) {
    return workspacePageLink(item.routeName)
  } else {
    return item.href
  }
}

// A workspace without events opens on its lists, and an old link into the
// events area lands there too; the same the other way round. It waits for the
// sync, because the copy on this device may be from before an area came back
// on, and a link sent about it would be lost. An event still to be found may
// be in another workspace, which has events. One that is known to be is left
// for the list of events first, so that Back returns to it.
const eventLinkStore = useEventLinkStore()
const eventPending = computed(() =>
  eventLinkStore.isPending(String(route.params?.id))
)
const isEventElsewhere = computed(() => {
  const event = objectPoolStore.get('event', String(route.params?.id))
  return event !== undefined && event.workspaceId !== currentWorkspace.value?.id
})
watch(
  [
    eventsOn,
    tasksOn,
    () => route.name,
    hasSynced,
    () => eventPending.value || isEventElsewhere.value,
  ],
  ([events, tasks, routeName, synced, isLeftAlone]) => {
    if (typeof routeName !== 'string' || !synced || isLeftAlone) return
    if (!events && isEventsRoute(routeName)) {
      void router.replace('/tasks')
    } else if (!tasks && routeName === 'tasks') {
      void router.replace('/')
    }
  },
  { immediate: true }
)

const userNavigation = [{ name: 'Settings', href: '/settings' }]

// The old address of a workspace page counts as that page
const currentRouteName = computed(() => route.meta.workspacePage ?? route.name)

const eventDetailRoutes = new Set([
  'event',
  'event-planning',
  'event-planning-vote',
  'event-planning-date-ranges',
  'event-rsvp',
  'event-days',
  'event-expenses',
  'event-chores',
])

const currentEvent = computed(() => {
  const name = route.name as string
  const id = route.params?.id as string | undefined
  if (!id || !eventDetailRoutes.has(name)) return null
  return objectPoolStore.get('event', id) ?? null
})

const currentEventName = computed(() => currentEvent.value?.name ?? null)

// Opening an event is itself the act of focusing it — nobody should have to
// "enter event mode" explicitly. A peek at a long-finished event still pins,
// but `useFocusedEvent` refuses to honour a pin that has decayed, so the peek
// doesn't stick.
const { focusedEvent, pinEvent } = useFocusedEvent()
watch(
  currentEvent,
  (event) => {
    if (event) pinEvent(event.id)
  },
  { immediate: true }
)

// Pages where naming a focused event adds nothing: the events list is where
// you go to *choose* one, so a bar pinning one competes with the list right
// below it, and settings is account-level work with no event context at all.
const focusBarSuppressedRoutes = new Set(['events'])

// Each event gets its own page: a reused one would keep what was open, such
// as an editor, and save it to the next event
const pageEventId = computed(() => {
  if (eventDetailRoutes.has(route.name as string)) {
    return String(route.params.id)
  } else {
    return undefined
  }
})

// The bar follows the URL when there is one, and the focused event otherwise,
// so chores/settle-up/dashboard all say which event they're about. While the
// URL's event isn't here, naming another one above its page would mislead.
const subheaderEvent = computed(() => {
  const name = route.name as string
  if (!eventsOn.value) {
    return null
  } else if (currentEvent.value) {
    return currentEvent.value
  } else if (
    focusBarSuppressedRoutes.has(name) ||
    eventDetailRoutes.has(name) ||
    name?.startsWith('settings')
  ) {
    return null
  } else {
    return focusedEvent.value
  }
})

const routeTitleMap: Record<string, string> = {
  home: 'Dashboard',
  settings: 'Settings',
  'settings-profile': 'Profile · Settings',
  'settings-login': 'Login · Settings',
  'settings-payment': 'Payment · Settings',
  events: 'Events',
  'settle-up': 'Settle up',
  event: '',
  'event-planning': 'Planning',
  'event-planning-vote': 'Vote',
  'event-planning-date-ranges': 'Date Ranges',
  'event-rsvp': 'RSVP',
  'event-days': 'Days',
  'event-expenses': 'Expenses',
  'event-chores': 'Chores',
  chores: 'Chores',
  tasks: 'Tasks',
  members: 'Members',
}

watchEffect(() => {
  const parts: string[] = []
  const routeName = currentRouteName.value as string
  const pageTitle = routeTitleMap[routeName]
  if (pageTitle !== undefined) {
    if (eventDetailRoutes.has(routeName)) {
      if (pageTitle) parts.push(pageTitle)
      if (currentEventName.value) parts.push(currentEventName.value)
    } else if (pageTitle) {
      parts.push(pageTitle)
    }
  }
  if (currentWorkspace.value?.name) parts.push(currentWorkspace.value.name)
  document.title = parts.length > 0 ? parts.join(' - ') : 'Tayaway'
})

function isActive(routeName: string): boolean {
  const currentName = currentRouteName.value as string
  if (routeName === 'events') {
    return currentName === 'events' || currentName?.startsWith('event')
  }
  return currentName === routeName
}

const { signOut: handleSignOut } = useSignOut()
</script>

<template>
  <!-- Loading screen while waiting for initial sync -->
  <div
    v-if="!appShown"
    class="bg-surface-page flex min-h-screen flex-col items-center justify-center"
  >
    <div class="text-center">
      <div
        class="inline-block h-12 w-12 animate-spin rounded-full border-4 border-amber-600 border-t-transparent"
      />
      <p class="text-ink mt-4 text-lg font-medium">Loading...</p>
    </div>
  </div>

  <div v-else class="min-h-full">
    <!-- Staleness warning banner (cache a day old or more) -->
    <Transition
      enter-active-class="transition ease-out duration-200"
      enter-from-class="-translate-y-full opacity-0"
      enter-to-class="translate-y-0 opacity-100"
      leave-active-class="transition ease-in duration-150"
      leave-from-class="translate-y-0 opacity-100"
      leave-to-class="-translate-y-full opacity-0"
    >
      <div
        v-if="showWarningBanner"
        class="bg-state-warning-fill text-state-warning-ink relative flex items-center justify-between gap-x-4 px-4 py-2 text-sm font-medium sm:px-6"
        role="alert"
      >
        <p>
          You've been offline for {{ warningBannerDays }}
          {{ warningBannerDays === 1 ? 'day' : 'days' }}. Some data may be
          outdated.
        </p>
        <button
          type="button"
          class="-mr-1 shrink-0 rounded p-1 hover:bg-black/5 dark:hover:bg-white/10"
          aria-label="Dismiss"
          @click="warningBannerDismissed = true"
        >
          <XCircleIcon class="size-5" aria-hidden="true" />
        </button>
      </div>
    </Transition>

    <Disclosure
      v-slot="{ open, close }"
      as="nav"
      class="bg-nav sticky top-[var(--storage-notice-height,0px)] z-40"
    >
      <div class="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div class="flex h-16 items-center justify-between">
          <div class="flex min-w-0 items-center">
            <!-- Shrinkable, not shrink-0: a long workspace name used to push
                 the whole bar wider than the viewport in the band just above
                 the md breakpoint (768px is iPad portrait). The name yields
                 first; the nav items and right rail keep their width. -->
            <div class="min-w-0">
              <!-- Single workspace: just show name -->
              <router-link
                v-if="otherWorkspaces.length === 0"
                to="/"
                data-testid="current-workspace-name"
                class="text-nav-text focus-visible:outline-nav-text block truncate rounded text-xl font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {{ currentWorkspace?.name ?? 'Tayaway' }}
              </router-link>
              <!-- Multiple workspaces: name links to dashboard, chevron opens dropdown -->
              <div v-else class="relative flex min-w-0 items-center gap-2">
                <router-link
                  to="/"
                  data-testid="current-workspace-name"
                  class="text-nav-text focus-visible:outline-nav-text block truncate rounded text-xl font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {{ currentWorkspace?.name ?? 'Tayaway' }}
                </router-link>
                <Menu as="div" class="relative">
                  <!-- Same 28px-visual / 44px-target treatment as the event
                       switcher below it, and a real focus ring: this button
                       used to clear its outline without offering one back. -->
                  <MenuButton
                    data-testid="workspace-switcher-trigger"
                    aria-label="Switch workspace"
                    class="text-nav-text hover:bg-nav-hover focus-visible:outline-nav-text relative flex size-7 shrink-0 items-center justify-center rounded-md transition-colors after:absolute after:-inset-2 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    <ChevronDownIcon class="size-5" aria-hidden="true" />
                  </MenuButton>
                  <transition
                    enter-active-class="transition ease-out duration-100"
                    enter-from-class="transform opacity-0 scale-95"
                    enter-to-class="transform opacity-100 scale-100"
                    leave-active-class="transition ease-in duration-75"
                    leave-from-class="transform opacity-100 scale-100"
                    leave-to-class="transform opacity-0 scale-95"
                  >
                    <MenuItems
                      class="bg-surface ring-ring-hairline absolute left-0 z-10 mt-2 w-56 origin-top-left rounded-md py-1 shadow-lg ring-1 focus:outline-hidden"
                    >
                      <MenuItem
                        v-for="ws in otherWorkspaces"
                        :key="ws.id"
                        v-slot="{ active }"
                      >
                        <button
                          type="button"
                          data-testid="workspace-switcher-option"
                          :data-workspace-id="ws.id"
                          :class="[
                            active ? 'bg-btn-secondary-fill' : '',
                            'text-ink flex w-full items-center justify-between px-4 py-2 text-left text-sm',
                          ]"
                          @click="workspaceStore.switchWorkspace(ws.id)"
                        >
                          <span>{{ ws.name }}</span>
                          <UnreadDot
                            :count="unreadCountByOtherWorkspace.get(ws.id) ?? 0"
                          />
                        </button>
                      </MenuItem>
                    </MenuItems>
                  </transition>
                </Menu>
              </div>
            </div>
            <div class="hidden md:block">
              <div
                class="ml-4 flex items-baseline space-x-2 lg:ml-10 lg:space-x-4"
                data-testid="main-nav"
              >
                <router-link
                  v-for="item in navigation"
                  :key="item.name"
                  :to="item.href"
                  :class="[
                    isActive(item.routeName)
                      ? 'bg-nav-active text-nav-text shadow-[inset_0_1px_2px_rgba(0,0,0,0.15)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]'
                      : 'text-nav-text hover:bg-nav-hover',
                    'focus-visible:outline-nav-text rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2',
                  ]"
                  :aria-current="isActive(item.routeName) ? 'page' : undefined"
                >
                  {{ item.name }}
                </router-link>
              </div>
            </div>
          </div>
          <div class="hidden md:block">
            <div class="ml-4 flex items-center md:ml-6">
              <!-- Stale cache indicator: "Last synced X ago" -->
              <TimeAnchor
                v-if="showLastSynced && lastSyncedAt"
                :at="lastSyncedAt"
                class="text-nav-text-muted mr-3 text-xs"
                >Last synced</TimeAnchor
              >

              <!-- Connection status badge -->
              <button
                v-if="showConnectionBadge"
                type="button"
                class="mr-3 inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-gray-900/40 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-gray-900/60"
                title="Click to reconnect"
                @click="wsStore.reconnect()"
              >
                <span class="inline-block size-2 rounded-full bg-gray-300" />
                Offline
              </button>

              <!-- Search / command palette -->
              <button
                type="button"
                data-testid="navbar-search"
                aria-keyshortcuts="Meta+K Control+K"
                class="bg-nav text-nav-text-muted hover:bg-nav-hover hover:text-nav-text focus-visible:outline-nav-text relative flex items-center gap-1.5 rounded-md px-2 py-1 focus-visible:outline-2 focus-visible:outline-offset-2"
                @click="openCommandPalette"
              >
                <span class="sr-only">Search</span>
                <MagnifyingGlassIcon class="size-6" aria-hidden="true" />
                <!-- Inherits the button's text colour so the hint lights up
                     with the icon rather than staying muted behind it. -->
                <kbd
                  class="border-nav-line hidden rounded border px-1.5 py-0.5 font-sans text-xs lg:inline"
                  aria-hidden="true"
                >
                  {{ searchShortcut }}
                </kbd>
              </button>

              <!-- Notifications inbox -->
              <NotificationBell class="ml-2" />

              <!-- Profile dropdown -->
              <Menu as="div" class="relative ml-3">
                <div>
                  <MenuButton
                    data-testid="user-menu-button"
                    class="bg-nav focus-visible:outline-nav-text relative flex max-w-xs items-center rounded-full text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    <span class="sr-only">Open user menu</span>
                    <AppAvatar
                      data-testid="user-initial"
                      :initials="user ? getInitials(user) : '?'"
                      size="sm"
                      variant="nav"
                    />
                  </MenuButton>
                </div>
                <transition
                  enter-active-class="transition ease-out duration-100"
                  enter-from-class="transform opacity-0 scale-95"
                  enter-to-class="transform opacity-100 scale-100"
                  leave-active-class="transition ease-in duration-75"
                  leave-from-class="transform opacity-100 scale-100"
                  leave-to-class="transform opacity-0 scale-95"
                >
                  <MenuItems
                    class="bg-surface ring-ring-hairline absolute right-0 z-10 mt-2 w-48 origin-top-right rounded-md py-1 shadow-lg ring-1 focus:outline-hidden"
                  >
                    <div
                      class="border-line text-ink truncate border-b px-4 py-2 text-sm"
                    >
                      {{ user?.email }}
                    </div>
                    <MenuItem
                      v-for="item in userNavigation"
                      :key="item.name"
                      v-slot="{ active, close: closeMenu }"
                    >
                      <button
                        type="button"
                        :class="[
                          active ? 'bg-btn-secondary-fill' : '',
                          'text-ink block w-full px-4 py-2 text-left text-sm',
                        ]"
                        @click="
                          () => {
                            closeMenu()
                            router.push(item.href)
                          }
                        "
                      >
                        {{ item.name }}
                      </button>
                    </MenuItem>
                    <MenuItem v-slot="{ active }">
                      <button
                        type="button"
                        data-testid="sync-status-button"
                        :class="[
                          active ? 'bg-btn-secondary-fill' : '',
                          'text-ink block w-full px-4 py-2 text-left text-sm',
                        ]"
                        @click="syncPanelOpen = true"
                      >
                        Sync status
                      </button>
                    </MenuItem>
                    <MenuItem v-slot="{ active }">
                      <button
                        type="button"
                        data-testid="log-out-button"
                        :class="[
                          active ? 'bg-btn-secondary-fill' : '',
                          'text-ink block w-full px-4 py-2 text-left text-sm',
                        ]"
                        @click="handleSignOut"
                      >
                        Log out
                      </button>
                    </MenuItem>
                  </MenuItems>
                </transition>
              </Menu>
            </div>
          </div>
          <div class="-mr-2 flex items-center gap-1 md:hidden">
            <!-- Search / command palette -->
            <button
              type="button"
              data-testid="navbar-search-mobile"
              aria-keyshortcuts="Meta+K Control+K"
              class="bg-nav text-nav-text-muted hover:bg-nav-hover hover:text-nav-text focus-visible:outline-nav-text relative inline-flex items-center justify-center rounded-md p-2 focus-visible:outline-2 focus-visible:outline-offset-2"
              @click="openCommandPalette"
            >
              <span class="sr-only">Search</span>
              <MagnifyingGlassIcon class="size-6" aria-hidden="true" />
            </button>

            <!-- Mobile menu button -->
            <DisclosureButton
              class="group bg-nav text-nav-text-muted hover:bg-nav-hover hover:text-nav-text focus-visible:outline-nav-text relative inline-flex items-center justify-center rounded-md p-2 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <span class="sr-only">Open main menu</span>
              <Bars3Icon
                :class="['size-6', open ? 'hidden' : 'block']"
                aria-hidden="true"
              />
              <XMarkIcon
                :class="['size-6', open ? 'block' : 'hidden']"
                aria-hidden="true"
              />
            </DisclosureButton>
          </div>
        </div>
      </div>

      <DisclosurePanel class="md:hidden">
        <!-- Mobile workspace switcher -->
        <div
          v-if="otherWorkspaces.length > 0"
          class="border-nav-active border-b px-3 pt-2 pb-3"
        >
          <p
            class="text-nav-text-muted px-2 text-xs font-semibold tracking-wide uppercase"
          >
            Switch workspace
          </p>
          <button
            v-for="ws in otherWorkspaces"
            :key="ws.id"
            type="button"
            class="text-nav-text hover:bg-nav-hover mt-1 flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-base font-medium"
            @click="
              () => {
                close()
                void workspaceStore.switchWorkspace(ws.id)
              }
            "
          >
            <span>{{ ws.name }}</span>
            <UnreadDot
              :count="unreadCountByOtherWorkspace.get(ws.id) ?? 0"
              on-nav
            />
          </button>
        </div>
        <div class="space-y-1 px-2 pt-2 pb-3 sm:px-3">
          <router-link
            v-for="item in navigation"
            :key="item.name"
            :to="item.href"
            :class="[
              isActive(item.routeName)
                ? 'bg-nav-active text-nav-text shadow-[inset_0_1px_2px_rgba(0,0,0,0.15)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)]'
                : 'text-nav-text hover:bg-nav-hover',
              'block rounded-md px-3 py-2 text-base font-medium',
            ]"
            :aria-current="isActive(item.routeName) ? 'page' : undefined"
            @click="close"
          >
            {{ item.name }}
          </router-link>
        </div>
        <div class="border-nav-active border-t pt-4 pb-3">
          <div class="flex items-center px-5">
            <div class="shrink-0">
              <AppAvatar
                :initials="user ? getInitials(user) : '?'"
                variant="nav"
              />
            </div>
            <div class="ml-3 min-w-0 flex-1">
              <div class="text-nav-text truncate text-base font-medium">
                {{ user?.email }}
              </div>
              <!-- Mobile stale cache indicator -->
              <TimeAnchor
                v-if="showLastSynced && lastSyncedAt"
                :at="lastSyncedAt"
                class="text-nav-text-muted block text-xs"
                >Last synced</TimeAnchor
              >
            </div>
            <button
              v-if="showConnectionBadge"
              type="button"
              class="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-gray-900/40 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-gray-900/60"
              title="Click to reconnect"
              @click="wsStore.reconnect()"
            >
              <span class="inline-block size-2 rounded-full bg-gray-300" />
              Offline
            </button>
          </div>
          <div class="mt-3 space-y-1 px-2">
            <router-link
              v-for="item in userNavigation"
              :key="item.name"
              :to="item.href"
              class="text-nav-text hover:bg-nav-hover block rounded-md px-3 py-2 text-base font-medium"
              @click="close"
            >
              {{ item.name }}
            </router-link>
            <button
              type="button"
              class="text-nav-text hover:bg-nav-hover block w-full rounded-md px-3 py-2 text-left text-base font-medium"
              @click="
                () => {
                  close()
                  syncPanelOpen = true
                }
              "
            >
              Sync status
            </button>
            <button
              type="button"
              class="text-nav-text hover:bg-nav-hover block w-full rounded-md px-3 py-2 text-left text-base font-medium"
              @click="
                () => {
                  close()
                  handleSignOut()
                }
              "
            >
              Log out
            </button>
          </div>
        </div>
      </DisclosurePanel>
    </Disclosure>

    <header v-if="$slots.header" class="bg-surface shadow">
      <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <slot name="header" />
      </div>
    </header>

    <!-- Event subheader -->
    <EventSubheader v-if="subheaderEvent" :event="subheaderEvent" />

    <main>
      <div class="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <RouterView :key="pageEventId" />
      </div>
    </main>
  </div>

  <CommandPalette />

  <!-- Pending changes indicator -->
  <Transition
    enter-active-class="transition ease-out duration-300"
    enter-from-class="translate-y-full opacity-0"
    enter-to-class="translate-y-0 opacity-100"
    leave-active-class="transition ease-in duration-200"
    leave-from-class="translate-y-0 opacity-100"
    leave-to-class="translate-y-full opacity-0"
  >
    <div
      v-if="showPendingPill"
      data-testid="pending-changes-pill"
      class="fixed bottom-20 left-1/2 z-50 -translate-x-1/2"
    >
      <button
        type="button"
        class="bg-primary text-primary-ink flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium shadow-lg"
        @click="syncPanelOpen = true"
      >
        <template v-if="failedCount > 0">
          {{ failedCount }} change{{ failedCount === 1 ? '' : 's' }}
          couldn't be saved
        </template>
        <template v-else-if="stuckCount > 0">
          {{ stuckCount }} change{{ stuckCount === 1 ? ' is' : 's are' }}
          not getting through
        </template>
        <template v-else-if="isProcessing">
          Syncing {{ pendingCount }} change{{ pendingCount === 1 ? '' : 's' }}…
        </template>
        <template v-else>
          {{ pendingCount }} pending change{{ pendingCount === 1 ? '' : 's' }}
        </template>
      </button>
    </div>
  </Transition>
  <SyncStatusPanel :open="syncPanelOpen" @close="syncPanelOpen = false" />
</template>
