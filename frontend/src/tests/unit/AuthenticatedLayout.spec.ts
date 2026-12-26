import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { useWebSocketStore } from '@/stores/websocket'
import AuthenticatedLayout from '@/layouts/AuthenticatedLayout.vue'

// Mock vue-router
vi.mock('vue-router', () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
  useRoute: () => ({
    name: 'home',
    meta: {},
  }),
}))

function mountLayout() {
  setActivePinia(createPinia())
  return mount(AuthenticatedLayout, {
    shallow: true,
    global: {
      stubs: {
        'router-link': true,
        RouterView: { template: '<input data-testid="page" />' },
        Disclosure: true,
        DisclosureButton: true,
        DisclosurePanel: true,
        Menu: true,
        MenuButton: true,
        MenuItem: true,
        MenuItems: true,
      },
    },
  })
}

function signIn() {
  useAuthStore().account = {
    id: 'user-1',
    email: 'user-1@example.com',
    name: null,
    phoneNumber: null,
    birthday: null,
    locationName: null,
    latitude: null,
    longitude: null,
    iban: null,
    ibanHolderName: null,
    timezone: null,
  }
}

// Two layouts at once would fight over what they share
enableAutoUnmount(afterEach)

describe('AuthenticatedLayout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the loader until there is something to show', async () => {
    const wrapper = mountLayout()
    expect(wrapper.text()).toContain('Loading...')

    useWebSocketStore().appShown = true
    await nextTick()

    expect(wrapper.text()).not.toContain('Loading...')
    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)
  })

  it('shows the app when loading takes too long', async () => {
    const wrapper = mountLayout()
    signIn()

    await vi.advanceTimersByTimeAsync(15_000)

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)
  })

  it('takes the page away when the session ends', async () => {
    const wrapper = mountLayout()
    const socket = useWebSocketStore()
    socket.appShown = true
    await nextTick()

    socket.$reset()
    await nextTick()

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(false)
  })

  it('takes the page away when the session ends after loading took too long', async () => {
    const wrapper = mountLayout()
    signIn()
    await vi.advanceTimersByTimeAsync(15_000)

    useAuthStore().account = null
    useWebSocketStore().$reset()
    await nextTick()

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(false)
  })

  it("doesn't bring the page back while signing out takes long", async () => {
    const wrapper = mountLayout()
    signIn()
    const socket = useWebSocketStore()
    socket.appShown = true
    await nextTick()

    useAuthStore().account = null
    socket.$reset()
    await vi.advanceTimersByTimeAsync(30_000)

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(false)
    expect(socket.appShown).toBe(false)
  })

  it('limits the loader for whoever signs in next', async () => {
    const wrapper = mountLayout()
    signIn()
    const socket = useWebSocketStore()
    socket.appShown = true
    await vi.advanceTimersByTimeAsync(20_000)

    socket.$reset()
    await vi.advanceTimersByTimeAsync(15_000)

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)
  })
})
