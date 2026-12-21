import { createRouter, createWebHistory } from 'vue-router'
import type { RouteLocationNormalized } from 'vue-router'
import { useAuthStore, useWorkspaceStore } from '@/stores'
import { hasPendingUpdate, applyPendingUpdate } from '@/api/autoUpdate'
import AuthenticatedLayout from '@/layouts/AuthenticatedLayout.vue'

const HomePage = () => import('@/pages/HomePage.vue')
const SettingsLayout = () => import('@/layouts/SettingsLayout.vue')
const SettingsProfilePage = () => import('@/pages/SettingsProfilePage.vue')
const SettingsLoginPage = () => import('@/pages/SettingsLoginPage.vue')
const SettingsPaymentPage = () => import('@/pages/SettingsPaymentPage.vue')
const SettingsNotificationsPage = () =>
  import('@/pages/SettingsNotificationsPage.vue')
const SettingsAppearancePage = () =>
  import('@/pages/SettingsAppearancePage.vue')
const SettingsWorkspaceGeneralPage = () =>
  import('@/pages/SettingsWorkspaceGeneralPage.vue')
const SettingsWorkspaceMembersPage = () =>
  import('@/pages/SettingsWorkspaceMembersPage.vue')
const EventsPage = () => import('@/pages/EventsPage.vue')
const EventCreatePage = () => import('@/pages/EventCreatePage.vue')
const EventPage = () => import('@/pages/EventPage.vue')
const EventPlanningPage = () => import('@/pages/EventPlanningPage.vue')
const EventPlanningVotePage = () => import('@/pages/EventPlanningVotePage.vue')
const EventPlanningDateRangesPage = () =>
  import('@/pages/EventPlanningDateRangesPage.vue')
const EventRsvpPage = () => import('@/pages/EventRsvpPage.vue')
const EventDaysPage = () => import('@/pages/EventDaysPage.vue')
const MembersPage = () => import('@/pages/MembersPage.vue')
const TasksPage = () => import('@/pages/TasksPage.vue')
const ChoresPage = () => import('@/pages/ChoresPage.vue')
const EventExpensesPage = () => import('@/pages/EventExpensesPage.vue')
const EventChoresPage = () => import('@/pages/EventChoresPage.vue')
const SettleUpPage = () => import('@/pages/SettleUpPage.vue')
const WorkspacePageHandOff = () => import('@/pages/WorkspacePageHandOff.vue')
const LoginPage = () => import('@/pages/LoginPage.vue')
const AuthVerifyPage = () => import('@/pages/AuthVerifyPage.vue')
const InviteAcceptPage = () => import('@/pages/InviteAcceptPage.vue')
const VerifyEmailChangePage = () => import('@/pages/VerifyEmailChangePage.vue')
const DesignGalleryPage = () => import('@/pages/DesignGalleryPage.vue')

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      component: AuthenticatedLayout,
      meta: { requiresAuth: true },
      children: [
        {
          path: '',
          name: 'home',
          component: HomePage,
        },
        { path: 'profile', redirect: '/settings/profile' },
        { path: 'account', redirect: '/settings/login' },
        {
          path: 'settings',
          name: 'settings',
          component: SettingsLayout,
          children: [
            {
              path: 'profile',
              name: 'settings-profile',
              component: SettingsProfilePage,
            },
            {
              path: 'login',
              name: 'settings-login',
              component: SettingsLoginPage,
            },
            { path: 'account', redirect: '/settings/login' },
            { path: 'security', redirect: '/settings/login' },
            {
              path: 'payment',
              name: 'settings-payment',
              component: SettingsPaymentPage,
            },
            {
              path: 'notifications',
              name: 'settings-notifications',
              component: SettingsNotificationsPage,
            },
            {
              path: 'appearance',
              name: 'settings-appearance',
              component: SettingsAppearancePage,
            },
            {
              path: 'workspaces/:id/general',
              name: 'settings-workspace-general',
              component: SettingsWorkspaceGeneralPage,
            },
            {
              path: 'workspaces/:id/members',
              name: 'settings-workspace-members',
              component: SettingsWorkspaceMembersPage,
            },
          ],
        },
        {
          path: 'events',
          name: 'events',
          component: EventsPage,
        },
        {
          path: 'events/new',
          name: 'events-new',
          component: EventCreatePage,
        },
        {
          path: 'events/:id',
          name: 'event',
          component: EventPage,
        },
        {
          path: 'events/:id/planning',
          name: 'event-planning',
          component: EventPlanningPage,
        },
        {
          path: 'events/:id/planning/vote',
          name: 'event-planning-vote',
          component: EventPlanningVotePage,
        },
        {
          path: 'events/:id/planning/date-ranges',
          name: 'event-planning-date-ranges',
          component: EventPlanningDateRangesPage,
        },
        {
          path: 'events/:id/rsvp',
          name: 'event-rsvp',
          component: EventRsvpPage,
        },
        {
          path: 'events/:id/days',
          name: 'event-days',
          component: EventDaysPage,
        },
        {
          path: 'events/:id/expenses',
          name: 'event-expenses',
          component: EventExpensesPage,
        },
        {
          path: 'events/:id/chores',
          name: 'event-chores',
          component: EventChoresPage,
        },
        {
          path: 'tasks',
          name: 'tasks',
          component: TasksPage,
        },
        {
          path: 'chores',
          name: 'chores',
          component: ChoresPage,
        },
        {
          path: 'workspaces/:workspaceId/settle-up',
          name: 'settle-up',
          component: SettleUpPage,
        },
        {
          path: 'workspaces/:workspaceId/members',
          name: 'members',
          component: MembersPage,
        },
        {
          path: 'settle-up',
          component: WorkspacePageHandOff,
          props: { page: 'settle-up' },
        },
        {
          path: 'members',
          component: WorkspacePageHandOff,
          props: { page: 'members' },
        },
      ],
    },
    {
      path: '/login',
      name: 'login',
      component: LoginPage,
      meta: { requiresGuest: true, title: 'Login' },
    },
    {
      path: '/auth/verify',
      name: 'auth-verify',
      component: AuthVerifyPage,
      meta: { title: 'Verifying' },
    },
    {
      path: '/invite/accept',
      name: 'invite-accept',
      component: InviteAcceptPage,
      meta: { title: 'Accept Invitation' },
    },
    {
      path: '/verify-email',
      name: 'verify-email',
      component: VerifyEmailChangePage,
      meta: { title: 'Verify Email' },
    },
    {
      path: '/design',
      name: 'design',
      component: DesignGalleryPage,
      meta: { title: 'Design system' },
    },
  ],
})

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return /Loading chunk|Failed to fetch dynamically imported module/.test(
    error.message
  )
}

router.onError((error) => {
  if (!isChunkLoadError(error)) return

  const reloadKey = 'chunk_load_error_reloaded'
  if (sessionStorage.getItem(reloadKey)) return

  sessionStorage.setItem(reloadKey, '1')
  window.location.reload()
})

router.afterEach((to) => {
  const title = to.meta.title as string | undefined
  if (title) {
    document.title = title
  }
})

// A new app version waiting to activate turns the next in-app navigation
// into a hard load of the target URL: the user was leaving the page anyway,
// so this is a free quiet moment to pick up the update. A change of query
// alone, such as a filter, stays on the page and isn't one.
export function pendingUpdateGuard(
  to: Pick<RouteLocationNormalized, 'fullPath' | 'path'>,
  from?: Pick<RouteLocationNormalized, 'path'>
): false | undefined {
  const leaving = from === undefined || from.path !== to.path
  if (hasPendingUpdate() && leaving) {
    applyPendingUpdate(router.resolve(to.fullPath).href)
    return false
  }
}

router.beforeEach(pendingUpdateGuard)

// `?workspace=<id>` on a link from outside the app, such as a task reminder,
// opens that workspace first; the address then goes on without it
export async function workspaceLinkGuard(
  to: Pick<RouteLocationNormalized, 'path' | 'query' | 'hash'>,
  workspaces: { openFromLink: (id: string) => Promise<void> }
) {
  const workspaceId = to.query.workspace
  if (typeof workspaceId === 'string') {
    await workspaces.openFromLink(workspaceId)
    const query = { ...to.query }
    delete query.workspace
    return { path: to.path, query, hash: to.hash, replace: true }
  } else {
    return undefined
  }
}

router.beforeEach(async (to) => {
  const authStore = useAuthStore()

  // Initialize or re-initialize if token was added after initial load
  await authStore.initialize()

  if (to.meta.requiresAuth && !authStore.isAuthenticated) {
    return { name: 'login' }
  } else if (to.meta.requiresGuest && authStore.isAuthenticated) {
    return { name: 'home' }
  } else if (authStore.isAuthenticated) {
    return workspaceLinkGuard(to, useWorkspaceStore())
  }
})

export default router
