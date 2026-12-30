import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { installEventAddress } from './eventAddress'

const page = { template: '<div />' }

function setUp() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: page },
      { path: '/events', name: 'events', component: page },
      { path: '/events/:id', name: 'event', component: page },
      { path: '/events/:id/chores', name: 'event-chores', component: page },
    ],
  })
  const link = reactive({
    open: vi.fn(),
    leave: vi.fn(),
    switchedAwayFrom: null as string | null,
  })
  installEventAddress(router, link)
  return { router, link }
}

describe('installEventAddress', () => {
  it.each(['/events/evt-1', '/events/evt-1/chores'])(
    '%s opens the event it names',
    async (path) => {
      const { router, link } = setUp()
      await router.push(path)
      expect(link.open).toHaveBeenCalledWith('evt-1')
    }
  )

  it.each(['/', '/events'])('%s names no event', async (path) => {
    const { router, link } = setUp()
    await router.push(path)
    expect(link.open).not.toHaveBeenCalled()
    expect(link.leave).toHaveBeenCalled()
  })

  it('leaves the page of an event when the user goes to another workspace', async () => {
    const { router, link } = setUp()
    await router.push('/events/evt-1/chores')

    link.switchedAwayFrom = 'evt-1'
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/events')
  })

  it('stays on another page the user went to meanwhile', async () => {
    const { router, link } = setUp()
    await router.push('/')

    link.switchedAwayFrom = 'evt-1'
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/')
  })
})
