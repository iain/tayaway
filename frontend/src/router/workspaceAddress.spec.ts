import { describe, it, expect, vi } from 'vitest'
import { nextTick, reactive, watch } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { flushPromises } from '@vue/test-utils'
import {
  installWorkspaceAddress,
  type WorkspacesForAddress,
} from './workspaceAddress'

const Blank = { template: '<div />' }

type FakeWorkspaces = WorkspacesForAddress & { yours: string[] }

function fakeWorkspaces(current: string | null): FakeWorkspaces {
  const workspaces: FakeWorkspaces = reactive({
    currentWorkspaceId: current,
    yours: ['ws-a', 'ws-b'],
    isYours: (id: string) => workspaces.yours.includes(id),
    openFromLink: vi.fn(async (id: string) => {
      if (workspaces.isYours(id)) {
        workspaces.currentWorkspaceId = id
      }
    }),
  })
  return workspaces
}

function makeRouter(workspaces: WorkspacesForAddress): Router {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Blank },
      { path: '/tasks', component: Blank },
      {
        path: '/workspaces/:workspaceId/members',
        name: 'members',
        component: Blank,
      },
    ],
  })
  installWorkspaceAddress(router, workspaces)
  return router
}

async function settle(): Promise<void> {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

describe('workspace pages in the address', () => {
  it('opens the workspace a page names', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)

    await router.push('/workspaces/ws-b/members')

    expect(workspaces.openFromLink).toHaveBeenCalledWith('ws-b')
    expect(workspaces.currentWorkspaceId).toBe('ws-b')
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/ws-b/members')
  })

  it("gives your own workspace for one you're not in", async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)

    await router.push('/workspaces/ws-stranger/members?x=1')
    await settle()

    expect(router.currentRoute.value.fullPath).toBe(
      '/workspaces/ws-a/members?x=1'
    )
  })

  it("keeps the page you came from when you open one you're not in", async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/tasks')
    await router.push('/workspaces/ws-stranger/members')
    await settle()

    router.back()
    await settle()

    expect(router.currentRoute.value.fullPath).toBe('/tasks')
  })

  it('moves the address along when you switch, and Back goes back', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/tasks')
    await router.push('/workspaces/ws-a/members')

    workspaces.currentWorkspaceId = 'ws-b'
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/ws-b/members')

    router.back()
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/ws-a/members')
    expect(workspaces.currentWorkspaceId).toBe('ws-a')
  })

  it("replaces the address of a workspace that's no longer yours", async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/tasks')
    await router.push('/workspaces/ws-a/members')

    workspaces.yours = ['ws-b']
    workspaces.currentWorkspaceId = 'ws-b'
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/workspaces/ws-b/members')

    router.back()
    await settle()
    expect(router.currentRoute.value.fullPath).toBe('/tasks')
  })

  it('puts the workspace chosen at start-up in the address', async () => {
    const workspaces = fakeWorkspaces(null)
    workspaces.openFromLink = vi.fn().mockResolvedValue(undefined)
    const router = makeRouter(workspaces)
    await router.push('/workspaces/ws-stranger/members')

    workspaces.currentWorkspaceId = 'ws-a'
    await settle()

    expect(router.currentRoute.value.fullPath).toBe('/workspaces/ws-a/members')
  })

  it("doesn't trap Back on a workspace that's no longer yours", async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/tasks')
    await router.push('/workspaces/ws-a/members')
    workspaces.currentWorkspaceId = 'ws-b'
    await settle()
    workspaces.yours = ['ws-b']

    router.back()
    await settle()
    router.back()
    await settle()

    expect(router.currentRoute.value.fullPath).toBe('/tasks')
  })

  it('switches only once the page is reached', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/tasks')
    const inPageOnSwitch: string[] = []
    watch(
      () => workspaces.currentWorkspaceId,
      () => inPageOnSwitch.push(router.currentRoute.value.path)
    )

    await router.push('/workspaces/ws-b/members')
    await settle()

    expect(inPageOnSwitch).toEqual(['/workspaces/ws-b/members'])
  })

  it("doesn't switch for a page that was never reached", async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    router.beforeResolve((to) => to.path !== '/workspaces/ws-b/members')

    await router.push('/workspaces/ws-b/members')
    await settle()

    expect(workspaces.currentWorkspaceId).toBe('ws-a')
  })

  it('remembers the workspace of a link before start-up, ahead of its page', async () => {
    const workspaces = fakeWorkspaces(null)
    workspaces.openFromLink = vi.fn().mockResolvedValue(undefined)
    const router = makeRouter(workspaces)
    router.beforeResolve(() => false)

    await router.push('/workspaces/ws-b/members')

    expect(workspaces.openFromLink).toHaveBeenCalledWith('ws-b')
  })

  it('opens the workspace in ?workspace= and drops it from the address', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/workspaces/ws-a/members')

    await router.push('/tasks?workspace=ws-b&x=1#top')
    await settle()

    expect(workspaces.currentWorkspaceId).toBe('ws-b')
    expect(router.currentRoute.value.fullPath).toBe('/tasks?x=1#top')
  })

  it('gives way to another navigation started as you switch', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/workspaces/ws-a/members')
    // Caps the pushes, so a loop fails the test instead of hanging it
    const push = router.push.bind(router)
    let pushes = 0
    router.push = (to) => {
      pushes += 1
      if (pushes > 20) return Promise.resolve()
      return push(to)
    }

    workspaces.currentWorkspaceId = 'ws-b'
    void router.replace('/tasks')
    await settle()

    expect(pushes).toBeLessThan(5)
  })

  it('leaves pages without a workspace alone', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/tasks')

    workspaces.currentWorkspaceId = 'ws-b'
    await settle()

    expect(router.currentRoute.value.fullPath).toBe('/tasks')
    expect(workspaces.openFromLink).not.toHaveBeenCalled()
  })
})
