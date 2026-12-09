import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref, type Component } from 'vue'
import { useSyncStatusStore } from '@/stores/syncStatus'
import { useAuthStore } from '@/stores/auth'
import {
  ONLINE_ONLY_ACTIONS,
  useOnlineOnly,
  type OnlineOnlyAction,
} from '@/composables/useOnlineOnly'
import LoginPage from '@/pages/LoginPage.vue'
import SettingsLoginPage from '@/pages/SettingsLoginPage.vue'
import SettingsNotificationsPage from '@/pages/SettingsNotificationsPage.vue'
import InviteAcceptPage from '@/pages/InviteAcceptPage.vue'
import PasskeysList from '@/components/profile/PasskeysList.vue'
import SessionsList from '@/components/profile/SessionsList.vue'

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ query: { token: 'invite-token' }, params: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

const { rawApiMock } = vi.hoisted(() => ({
  rawApiMock: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  rawApi: rawApiMock,
}))

vi.mock('@/composables/usePushSubscription', () => ({
  usePushSubscription: () => ({
    supported: ref(true),
    permission: ref('default'),
    subscribing: ref(false),
    isSubscribed: async () => false,
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  }),
}))

const PASSKEY = {
  id: 'pk-1',
  name: 'Laptop',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastUsedAt: null,
}

const SESSIONS = {
  sessions: [
    { id: 's-1', current: true, expires_at: '2027-01-01T00:00:00.000Z' },
    { id: 's-2', current: false, expires_at: '2027-01-01T00:00:00.000Z' },
  ],
}

// Where each declared action starts, and the controls that start it
const SCREENS: Record<
  OnlineOnlyAction,
  {
    screen: Component
    open?: (page: VueWrapper) => Promise<void>
    shownOnline: number
    controls: (page: VueWrapper) => HTMLButtonElement[]
  }
> = {
  signIn: {
    shownOnline: 1,
    screen: LoginPage,
    open: async (page) => {
      await page.find('input[type="email"]').setValue('a@example.com')
    },
    controls: (page) => button(page, '[data-testid="submit-button"]'),
  },
  changeEmail: {
    shownOnline: 1,
    screen: SettingsLoginPage,
    open: async (page) => {
      await page.find('[data-testid="edit-email-button"]').trigger('click')
      await page.find('input[type="email"]').setValue('b@example.com')
    },
    controls: (page) => buttonNamed(page, 'Send link'),
  },
  managePasskeys: {
    shownOnline: 3,
    screen: PasskeysList,
    controls: (page) => [
      ...buttonNamed(page, 'Add passkey'),
      ...buttonNamed(page, 'Rename passkey'),
      ...buttonNamed(page, 'Delete passkey'),
    ],
  },
  manageSessions: {
    shownOnline: 1,
    screen: SessionsList,
    controls: (page) => buttonNamed(page, 'Revoke'),
  },
  managePushNotifications: {
    shownOnline: 1,
    screen: SettingsNotificationsPage,
    controls: (page) => buttonNamed(page, 'Enable'),
  },
  notificationSettings: {
    shownOnline: 1,
    screen: SettingsNotificationsPage,
    controls: (page) =>
      page
        .findAll('[role="group"] button')
        .map((chip) => chip.element as HTMLButtonElement),
  },
  acceptInvite: {
    shownOnline: 1,
    screen: InviteAcceptPage,
    controls: (page) =>
      page
        .findAll('[data-testid="accept-invite"]')
        .map((accept) => accept.element as HTMLButtonElement),
  },
}

// A control that isn't shown can't be started either, so these find
// what is there rather than insist on it
function button(page: VueWrapper, selector: string): HTMLButtonElement[] {
  return page.findAll(selector).map((b) => b.element as HTMLButtonElement)
}

function buttonNamed(page: VueWrapper, name: string): HTMLButtonElement[] {
  return page
    .findAll('button')
    .filter((b) => b.text().trim() === name)
    .map((b) => b.element as HTMLButtonElement)
}

function goOnline(online: boolean): void {
  useSyncStatusStore().connection = online ? 'connected' : 'offline'
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

async function show(action: OnlineOnlyAction): Promise<VueWrapper> {
  const { screen, open } = SCREENS[action]
  const page = mount(screen, {
    attachTo: document.body,
    global: {
      stubs: {
        RouterLink: true,
        PasskeysList: action !== 'managePasskeys',
        SessionsList: action !== 'manageSessions',
      },
    },
  })
  await flushPromises()
  if (open) await open(page)
  await flushPromises()
  return page
}

describe('[SYNC-G-706 property] every online-only action', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useAuthStore().$patch({
      user: { id: 'user-1', email: 'a@example.com' } as never,
    })
    vi.spyOn(useAuthStore(), 'listPasskeys').mockResolvedValue([
      PASSKEY,
    ] as never)
    rawApiMock.get.mockImplementation(async (path: string) => {
      if (path === '/auth/sessions') {
        return { data: SESSIONS, status: 200 }
      } else if (path.startsWith('/invites/info')) {
        return {
          data: { workspaceName: 'Cabin', email: 'a@example.com' },
          status: 200,
        }
      } else {
        return {
          data: {
            kinds: [
              {
                key: 'expense_added',
                channels: [{ channel: 'email', enabled: true, forced: false }],
              },
            ],
          },
          status: 200,
        }
      }
    })
  })

  afterEach(() => {
    goOnline(true)
    document.body.innerHTML = ''
  })

  it.each(ONLINE_ONLY_ACTIONS)(
    '%s says it needs a connection before starting, offline',
    async (action) => {
      goOnline(false)
      const reason = useOnlineOnly(action).reason.value

      const page = await show(action)

      expect(page.text()).toContain(reason)
      expect(
        SCREENS[action].controls(page).filter((control) => !control.disabled)
      ).toEqual([])
      page.unmount()
    }
  )

  it.each(ONLINE_ONLY_ACTIONS)(
    '%s says it needs a connection once the connection drops',
    async (action) => {
      goOnline(true)
      const page = await show(action)
      const shown = SCREENS[action].controls(page)

      goOnline(false)
      await flushPromises()

      expect(page.text()).toContain(useOnlineOnly(action).reason.value)
      expect(shown).toHaveLength(SCREENS[action].shownOnline)
      expect(shown.filter((control) => !control.disabled)).toEqual([])
      page.unmount()
    }
  )

  it.each(ONLINE_ONLY_ACTIONS)('%s can be started online', async (action) => {
    goOnline(true)

    const page = await show(action)

    const controls = SCREENS[action].controls(page)
    expect(controls).toHaveLength(SCREENS[action].shownOnline)
    expect(controls.filter((control) => control.disabled)).toEqual([])
    expect(page.find('[data-testid="online-only-reason"]').exists()).toBe(false)
    page.unmount()
  })
})
