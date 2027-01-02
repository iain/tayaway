import { createRouter, createWebHistory } from 'vue-router'
import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router'
import { useAuthStore } from '@/stores'
import {
  hasPendingUpdate,
  applyPendingUpdate,
  reloadAt,
} from '@/api/autoUpdate'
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
          redirect: (to) => ({
            path: '/events',
            query: { ...to.query, new: null },
          }),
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
          meta: { workspacePage: 'settle-up' },
        },
        {
          path: 'members',
          component: WorkspacePageHandOff,
          props: { page: 'members' },
          meta: { workspacePage: 'members' },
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

// Reloads once, as a chunk that is still gone after that won't come back
export function reloadOnChunkError(
  error: unknown,
  location: Pick<Location, 'reload'> = window.location
): void {
  if (!isChunkLoadError(error)) return

  const reloadKey = 'chunk_load_error_reloaded'
  if (sessionStorage.getItem(reloadKey)) return

  sessionStorage.setItem(reloadKey, '1')
  location.reload()
}

router.onError((error) => reloadOnChunkError(error))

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

function loginPage(sessionExpired: boolean): RouteLocationRaw {
  if (sessionExpired) {
    return { name: 'login', query: { reason: 'session_revoked' } }
  } else {
    return { name: 'login' }
  }
}

export async function authGuard(
  to: Pick<RouteLocationNormalized, 'fullPath' | 'meta'>
): Promise<RouteLocationRaw | undefined> {
  const authStore = useAuthStore()

  // Initialize or re-initialize if token was added after initial load
  await authStore.initialize()

  if (authStore.signedInElsewhere) {
    reloadAt(router.resolve(to.fullPath).href)
    // Not cancelled: after Back, the router would then move the history
    // forward again while the page loads
    return new Promise(() => {})
  } else if (to.meta.requiresAuth && !authStore.isAuthenticated) {
    return loginPage(authStore.sessionExpired)
  } else if (to.meta.requiresGuest && authStore.isAuthenticated) {
    return { name: 'home' }
  }
}

router.beforeEach(authGuard)

export default router
