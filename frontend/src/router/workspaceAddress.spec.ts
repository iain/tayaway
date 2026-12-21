import { describe, it, expect, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { flushPromises } from '@vue/test-utils'
import {
  installWorkspaceAddress,
  type WorkspacesForAddress,
} from './workspaceAddress'

const Blank = { template: '<div />' }

function fakeWorkspaces(current: string | null): WorkspacesForAddress {
  const workspaces: WorkspacesForAddress = reactive({
    currentWorkspaceId: current,
    allWorkspaces: [{ id: 'ws-a' }, { id: 'ws-b' }],
    openFromLink: vi.fn(async (id: string) => {
      if (workspaces.allWorkspaces.some((w) => w.id === id)) {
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

    expect(router.currentRoute.value.fullPath).toBe(
      '/workspaces/ws-a/members?x=1'
    )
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

    workspaces.allWorkspaces = [{ id: 'ws-b' }]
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

  it('still moves the address along after a navigation that failed', async () => {
    const workspaces = fakeWorkspaces('ws-a')
    const router = makeRouter(workspaces)
    await router.push('/workspaces/ws-a/members')
    vi.mocked(workspaces.openFromLink).mockRejectedValueOnce(new Error('down'))
    await router.push('/workspaces/ws-b/members').catch(() => {})

    workspaces.currentWorkspaceId = 'ws-b'
    await settle()

    expect(router.currentRoute.value.fullPath).toBe('/workspaces/ws-b/members')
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
