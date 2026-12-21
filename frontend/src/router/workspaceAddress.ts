import { watch } from 'vue'
import type { RouteLocationNormalized, Router } from 'vue-router'

// Workspace pages, such as Members, name their workspace in the address:
// /workspaces/:workspaceId/members. The app still shows one workspace at a
// time, so the address and the current workspace are kept the same: opening
// a page makes its workspace current, and when the current one changes some
// other way the address goes along. See doc/workspaces/across-workspaces.md.

const WORKSPACE_PAGES = ['members', 'settle-up'] as const
export type WorkspacePage = (typeof WORKSPACE_PAGES)[number]

export function isWorkspacePage(name: unknown): name is WorkspacePage {
  return WORKSPACE_PAGES.some((page) => page === name)
}

export interface WorkspacesForAddress {
  currentWorkspaceId: string | null
  allWorkspaces: { id: string }[]
  openFromLink: (id: string) => Promise<void>
}

export function workspacePagePath(
  workspaceId: string,
  page: WorkspacePage
): string {
  return `/workspaces/${workspaceId}/${page}`
}

function workspaceInAddress(route: RouteLocationNormalized): string | null {
  const workspaceId = route.params.workspaceId
  if (typeof workspaceId === 'string') {
    return workspaceId
  } else {
    return null
  }
}

export function installWorkspaceAddress(
  router: Router,
  workspaces: WorkspacesForAddress
): void {
  // Opening a workspace makes it current, so while a navigation is under
  // way the current workspace runs ahead of the address
  let navigating = false

  router.beforeEach(async (to) => {
    navigating = true
    const workspaceId = workspaceInAddress(to)
    if (workspaceId === null) return undefined

    await workspaces.openFromLink(workspaceId)
    const current = workspaces.currentWorkspaceId
    if (current !== null && current !== workspaceId) {
      return {
        name: to.name,
        params: { ...to.params, workspaceId: current },
        query: to.query,
        hash: to.hash,
        replace: true,
      }
    } else {
      return undefined
    }
  })

  router.afterEach(() => {
    navigating = false
    followCurrentWorkspace()
  })

  // A navigation that throws ends without afterEach
  router.onError(() => {
    navigating = false
  })

  // A switch to a workspace of yours is a step Back can undo; a workspace
  // that's no longer yours, or one start-up didn't keep, is just corrected
  function followCurrentWorkspace(): void {
    const route = router.currentRoute.value
    const inAddress = workspaceInAddress(route)
    const current = workspaces.currentWorkspaceId
    if (navigating || inAddress === null || current === null) return
    if (inAddress === current) return

    const stillYours = workspaces.allWorkspaces.some((w) => w.id === inAddress)
    void router.push({
      name: route.name,
      params: { ...route.params, workspaceId: current },
      query: route.query,
      hash: route.hash,
      replace: !stillYours,
    })
  }

  watch(() => workspaces.currentWorkspaceId, followCurrentWorkspace)
}
