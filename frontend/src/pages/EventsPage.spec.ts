import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useEventActions } from '@/composables/useEventActions'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useEventsStore, useWorkspaceStore } from '@/stores'
import { useObjectPoolStore } from '@/stores/objectPool'
import { makeEvent, makeWorkspace, seedPool } from '@/test/factories'
import EventsPage from './EventsPage.vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import CreateEventWizard from '@/components/events/CreateEventWizard.vue'

let page: VueWrapper
let router: Router

beforeEach(async () => {
  setActivePinia(createPinia())
  seedPool(
    useObjectPoolStore(),
    makeWorkspace({ id: 'ws-1' }),
    makeEvent({ id: 'evt-1', workspaceId: 'ws-1', name: 'Weekend away' })
  )
  useWorkspaceStore().currentWorkspaceId = 'ws-1'
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/events', component: EventsPage }],
  })
  await openAt('/events')
})

async function openAt(address: string): Promise<void> {
  await router.push(address)
  page = mount(EventsPage, { global: { plugins: [router] } })
  await flushPromises()
}

afterEach(() => page.unmount())

it('goes on showing the events when a change to one is refused', async () => {
  vi.spyOn(useCommandQueueStore(), 'enqueue').mockRejectedValue(
    new Error('Refused')
  )

  await useEventsStore()
    .createEvent({ name: 'Trip' })
    .catch(() => {})
  await flushPromises()

  expect(page.find('[data-testid="events-list"]').exists()).toBe(true)
})

describe('asked for a new event from elsewhere', () => {
  const wizardIsOpen = () => page.getComponent(CreateEventWizard).props('open')

  it('opens the wizard, once', async () => {
    page.unmount()
    useEventActions().triggerNewEvent()

    await openAt('/events')
    expect(wizardIsOpen()).toBe(true)

    page.unmount()
    await openAt('/events')
    expect(wizardIsOpen()).toBe(false)
  })

  it('opens the wizard on the page you are on', async () => {
    useEventActions().triggerNewEvent()
    await flushPromises()

    expect(wizardIsOpen()).toBe(true)
  })
})
