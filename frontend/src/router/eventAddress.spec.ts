import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { installEventAddress } from './eventAddress'

const page = { template: '<div />' }

function setUp() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: page },
      { path: '/events/new', name: 'events-new', component: page },
      { path: '/events/:id', name: 'event', component: page },
      { path: '/events/:id/chores', name: 'event-chores', component: page },
    ],
  })
  const link = { open: vi.fn(), leave: vi.fn() }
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

  it.each(['/', '/events/new'])('%s names no event', async (path) => {
    const { router, link } = setUp()
    await router.push(path)
    expect(link.open).not.toHaveBeenCalled()
    expect(link.leave).toHaveBeenCalled()
  })
})
