import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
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

    useWebSocketStore().hasSynced = true
    await nextTick()

    expect(wrapper.text()).not.toContain('Loading...')
    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)
  })

  it('shows the app when loading takes too long', async () => {
    const wrapper = mountLayout()

    await vi.advanceTimersByTimeAsync(15_000)

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)
  })

  it('[SYNC-G-1013] keeps the page, with what was typed in it, while it goes on trying to connect', async () => {
    const wrapper = mountLayout()
    const socket = useWebSocketStore()
    socket.connectionFailed = true
    await nextTick()
    await wrapper.find('[data-testid="page"]').setValue('Beach pic')

    socket.connectionFailed = false
    await nextTick()

    const page = wrapper.find<HTMLInputElement>('[data-testid="page"]')
    expect(page.exists()).toBe(true)
    expect(page.element.value).toBe('Beach pic')
  })

  it('[SYNC-G-1013] keeps the page while another workspace loads', async () => {
    const wrapper = mountLayout()
    const socket = useWebSocketStore()
    socket.hasSynced = true
    await nextTick()

    socket.hasSynced = false
    await nextTick()

    expect(wrapper.find('[data-testid="page"]').exists()).toBe(true)
  })
})
