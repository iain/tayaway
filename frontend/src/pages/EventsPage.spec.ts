import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useEventsStore, useWorkspaceStore } from '@/stores'
import { useObjectPoolStore } from '@/stores/objectPool'
import { makeEvent, makeWorkspace, seedPool } from '@/test/factories'
import EventsPage from './EventsPage.vue'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

let page: VueWrapper

beforeEach(() => {
  setActivePinia(createPinia())
  seedPool(
    useObjectPoolStore(),
    makeWorkspace({ id: 'ws-1' }),
    makeEvent({ id: 'evt-1', workspaceId: 'ws-1', name: 'Weekend away' })
  )
  useWorkspaceStore().currentWorkspaceId = 'ws-1'
  page = mount(EventsPage, { global: { stubs: { RouterLink: true } } })
})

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
